package com.powlshaw.app.nativeio;

import android.app.Activity;
import android.app.Dialog;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.annotation.ActivityCallback;
import android.content.SharedPreferences;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.Color;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.ImageView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.powlshaw.app.MainActivity;
import com.powlshaw.app.R;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.CookieHandler;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Map;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;

@CapacitorPlugin(name = "PowlShawDeviceBridge")
public final class PowlShawDeviceBridgePlugin extends Plugin {
    public static final String OPEN_BOOK = "com.powlshaw.app.OPEN_BOOK";
    private OnBackPressedCallback back;
    private String surface = "Shell", layer = "None";
    private boolean awaitingSnapshot;
    private ImageView veil;
    private JSArray books;
    private SharedPreferences settings;

    @Override public void load() {
        settings = getContext().getSharedPreferences("device", 0);
        getActivity().runOnUiThread(this::applyPrivacy);
    }

    private Dialog community;
    private boolean exporting;

    static boolean communityUrl(String url) {
        if (url == null || url.contains("\\")) return false;
        try {
            URI uri = URI.create(url);
            return "https".equals(uri.getScheme()) && "powlshaw.com".equals(uri.getRawAuthority());
        } catch (IllegalArgumentException malformed) {
            return false;
        }
    }

    @PluginMethod public void openCommunityView(PluginCall call) {
        String url = call.getString("url");
        if (!communityUrl(url)) {
            call.reject("Invalid community URL");
            return;
        }
        getActivity().runOnUiThread(() -> {
            if (community != null || getActivity().isFinishing()) {
                call.reject("Community unavailable");
                return;
            }
            Dialog dialog = new Dialog(getActivity(), android.R.style.Theme_DeviceDefault_NoActionBar);
            LinearLayout content = new LinearLayout(dialog.getContext());
            content.setOrientation(LinearLayout.VERTICAL);
            Button close = new Button(dialog.getContext());
            close.setText("关闭");
            close.setOnClickListener(v -> dialog.dismiss());
            content.addView(close);
            WebView view = new WebView(dialog.getContext());
            content.addView(view, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
            WebSettings web = view.getSettings();
            web.setAllowFileAccess(false);
            web.setAllowContentAccess(false);
            web.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            web.setJavaScriptEnabled(true);
            web.setDomStorageEnabled(true);
            String agent = call.getString("userAgent", "");
            web.setUserAgentString((agent.matches("[ -~]{1,512}") ? agent : web.getUserAgentString())
                + " PowlShawCommunity/2");
            view.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                    String next = request.getUrl().toString();
                    if (community == dialog && request.isForMainFrame() && next.startsWith("powlshaw://")) {
                        notifyListeners("communityDeepLink", new JSObject().put("url", next));
                        dialog.dismiss();
                    }
                    return !communityUrl(next);
                }

                @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                    return communityUrl(request.getUrl().toString()) ? null :
                        new WebResourceResponse("text/plain", "UTF-8", null);
                }
            });
            dialog.setContentView(content);
            dialog.setCancelable(true); // System Back dismisses the dialog, including predictive Back.
            dialog.setOnDismissListener(ignored -> {
                view.stopLoading();
                content.removeView(view);
                view.destroy();
                if (community == dialog) {
                    community = null;
                    notifyListeners("communityClosed", new JSObject());
                }
            });
            dialog.show();
            community = dialog;
            view.loadUrl(url);
            call.resolve();
        });
    }

    @PluginMethod public void closeCommunityView(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (community != null) community.dismiss();
            call.resolve();
        });
    }

    @Override protected void handleOnDestroy() {
        if (community != null) community.dismiss();
    }

    @PluginMethod public void exportFile(PluginCall call) {
        String filename = call.getString("filename", "").replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_")
            .trim().replaceFirst("^\\.+", "");
        String mime = call.getString("mimeType", "");
        if (filename.isEmpty() || filename.getBytes(StandardCharsets.UTF_8).length > 255 ||
            !mime.matches("[A-Za-z0-9.+_-]+/[A-Za-z0-9.+_-]+") || call.getString("base64") == null) {
            call.reject("Invalid export");
            return;
        }
        Intent picker = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mime).putExtra(Intent.EXTRA_TITLE, filename);
        getActivity().runOnUiThread(() -> {
            if (exporting) {
                call.reject("Export already pending");
                return;
            }
            exporting = true;
            try {
                startActivityForResult(call, picker, "exportSelected");
            } catch (RuntimeException error) {
                exporting = false;
                call.reject("Save dialog unavailable");
            }
        });
    }

    @ActivityCallback private void exportSelected(PluginCall call, ActivityResult result) {
        exporting = false;
        if (call == null) return;
        if (result.getResultCode() == Activity.RESULT_CANCELED) {
            call.resolve(new JSObject().put("status", "cancelled"));
            return;
        }
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null || !"content".equals(uri.getScheme())) {
            call.reject("Invalid export destination");
            return;
        }
        execute(() -> {
            try {
                String encoded = call.getString("base64");
                byte[] bytes = Base64.decode(encoded, Base64.NO_WRAP);
                if (!Base64.encodeToString(bytes, Base64.NO_WRAP).equals(encoded)) throw new IOException();
                try (OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
                    if (out == null) throw new IOException();
                    out.write(bytes);
                }
                call.resolve(new JSObject().put("status", "saved").put("path", uri.toString()));
            } catch (IOException | RuntimeException error) {
                call.reject("Export failed");
            }
        });
    }

    public void bindBack(OnBackPressedCallback callback) {
        back = callback;
        refreshBack();
    }

    private void refreshBack() {
        // A disabled callback hands root gestures to Android, including its exit animation.
        if (back != null) back.setEnabled(!("Shell".equals(surface) && "None".equals(layer)));
    }

    // CapacitorCookies installs a process-wide WebView cookie jar. Delegate all other
    // connections unchanged, including concurrent requests on other threads.
    private static final ThreadLocal<Boolean> isolated = new ThreadLocal<>();
    private static final class ScopedCookies extends CookieHandler {
        private final CookieHandler delegate;
        ScopedCookies(CookieHandler delegate) { this.delegate = delegate; }

        @Override public Map<String, List<String>> get(URI uri, Map<String, List<String>> headers)
                throws IOException {
            return isolated.get() != null ? Collections.emptyMap() : delegate.get(uri, headers);
        }

        @Override public void put(URI uri, Map<String, List<String>> headers) throws IOException {
            if (isolated.get() == null) delegate.put(uri, headers);
        }
    }

    private static synchronized void isolateCookies() {
        CookieHandler handler = CookieHandler.getDefault();
        if (handler != null && !(handler instanceof ScopedCookies))
            CookieHandler.setDefault(new ScopedCookies(handler));
        isolated.set(true);
    }

    @PluginMethod public void mobileApiRequest(PluginCall call) {
        String raw = call.getString("url", "");
        String method = call.getString("method", "");
        String body = call.getString("body");
        String auth = call.getString("authorization");
        URI uri;
        try {
            uri = URI.create(raw);
            if (!raw.startsWith("https://powlshaw.com/api/mobile/") ||
                !raw.substring("https://powlshaw.com/api/mobile/".length())
                    .matches("[A-Za-z0-9_/-]+(?:\\?[A-Za-z0-9_=&-]+)?") ||
                !"https".equals(uri.getScheme()) || !"powlshaw.com".equals(uri.getHost()) ||
                uri.getRawUserInfo() != null || raw.contains("\\") || raw.contains("..") ||
                !(method.equals("GET") || method.equals("POST")) ||
                (body != null && !method.equals("POST")) ||
                (auth != null && !auth.matches("Bearer [A-Za-z0-9_-]+")))
                throw new IllegalArgumentException();
        } catch (IllegalArgumentException e) {
            call.reject("Invalid mobile request");
            return;
        }
        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                isolateCookies();
                connection = (HttpURLConnection) uri.toURL().openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setUseCaches(false);
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(15000);
                connection.setRequestMethod(method);
                if (auth != null) connection.setRequestProperty("Authorization", auth);
                if (body != null) {
                    byte[] payload = body.getBytes(StandardCharsets.UTF_8);
                    connection.setDoOutput(true);
                    connection.setFixedLengthStreamingMode(payload.length);
                    connection.setRequestProperty("Content-Type", "application/json");
                    try (OutputStream out = connection.getOutputStream()) { out.write(payload); }
                }
                int status = connection.getResponseCode();
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                try (InputStream in = status >= 400 ? connection.getErrorStream() : connection.getInputStream()) {
                    if (in != null) {
                        byte[] buffer = new byte[8192];
                        int n;
                        while ((n = in.read(buffer)) != -1) bytes.write(buffer, 0, n);
                    }
                }
                String type = connection.getContentType();
                call.resolve(new JSObject().put("status", status)
                    .put("body", bytes.toString("UTF-8")).put("contentType", type == null ? "" : type));
            } catch (Exception e) {
                call.reject("Mobile request failed");
            } finally {
                if (connection != null) connection.disconnect();
                isolated.remove();
            }
        }, "PowlShawMobileApi").start();
    }

    @PluginMethod public void setBackState(PluginCall call) {
        String next = call.getString("ActiveSurface", "");
        String top = call.getString("TopLayer", "");
        if (!next.matches("Shell|Reader|Community") ||
            !top.matches("Lightbox|FootnoteSlip|Sheet|SelectionDock|JumpMemorySlip|SearchPreview|HUD|Frontispiece|None")) {
            call.reject("Invalid back state"); return;
        }
        getActivity().runOnUiThread(() -> {
            surface = next;
            layer = top;
            awaitingSnapshot = false;
            refreshBack();
            call.resolve();
        });
    }

    public void preview(String event, float progress) {
        if (!awaitingSnapshot) notifyListeners(event, new JSObject().put("progress", progress));
    }

    public void commitBack() {
        if (awaitingSnapshot || !back.isEnabled()) return;
        awaitingSnapshot = true;
        notifyListeners("backCommit", new JSObject().put("ActiveSurface", surface).put("TopLayer", layer), true);
    }

    @PluginMethod public void lookupTerm(PluginCall call) {
        String term = call.getString("term", "").trim();
        if (term.isEmpty() || term.length() > 256) { call.reject("Invalid term"); return; }
        getActivity().runOnUiThread(() -> {
            try {
                getActivity().startActivity(new Intent(Intent.ACTION_PROCESS_TEXT).setType("text/plain")
                    .putExtra(Intent.EXTRA_PROCESS_TEXT, term).putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true));
                call.resolve();
            } catch (RuntimeException unavailable) { call.reject("Dictionary unavailable"); }
        });
    }

    private boolean enabled() { return settings.getBoolean("privacy", false); }

    private void applyPrivacy() {
        boolean enabled = enabled();
        if (Build.VERSION.SDK_INT >= 33) getActivity().setRecentsScreenshotEnabled(!enabled);
        if (!enabled) uncover();
    }

    @PluginMethod public void setPrivacyVeil(PluginCall call) {
        boolean enabled = call.getBoolean("enabled", false);
        boolean dark = call.getBoolean("isDark", false);
        String paper = call.getString("paperBgHex", "");
        if (!paper.matches("#[0-9a-fA-F]{6}")) { call.reject("Invalid paper color"); return; }
        getActivity().runOnUiThread(() -> {
            boolean changed = enabled != enabled();
            settings.edit().putBoolean("privacy", enabled).putBoolean("dark", dark)
                .putInt("paper", Color.parseColor(paper)).apply();
            applyPrivacy();
            if (changed || enabled) publish(call, enabled);
            else call.resolve();
        });
    }

    @SuppressWarnings("deprecation")
    @PluginMethod public void setSystemChrome(PluginCall call) {
        String hex = call.getString("backgroundColor", "");
        if (!hex.matches("#[0-9a-fA-F]{6}")) { call.reject("Invalid chrome color"); return; }
        boolean dark = call.getBoolean("dark", false);
        int bg = Color.parseColor(hex);
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            if (window != null) {
                View decor = window.getDecorView();
                decor.setBackgroundColor(bg);
                WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decor);
                controller.setAppearanceLightStatusBars(!dark);
                controller.setAppearanceLightNavigationBars(!dark);
                if (Build.VERSION.SDK_INT < 35) {
                    window.setStatusBarColor(bg);
                    window.setNavigationBarColor(bg);
                }
            }
            if (bridge != null && bridge.getWebView() != null) {
                bridge.getWebView().setBackgroundColor(bg);
            }
            call.resolve();
        });
    }

    public void cover() {
        if (!enabled() || Build.VERSION.SDK_INT >= 33 || veil != null) return;
        veil = new ImageView(getActivity());
        veil.setScaleType(ImageView.ScaleType.CENTER_INSIDE);
        veil.setImageResource(R.drawable.ic_splash_logo);
        if (settings.getBoolean("dark", false)) veil.setColorFilter(0xffebe6de);
        veil.setBackgroundColor(settings.getInt("paper", 0xfff7f6f3));
        getActivity().addContentView(veil, new ViewGroup.LayoutParams(-1, -1));
    }

    public void uncover() {
        if (veil == null) return;
        ((ViewGroup) veil.getParent()).removeView(veil);
        veil = null;
    }

    @PluginMethod public void updateDynamicShortcuts(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            books = call.getArray("books", new JSArray());
            publish(call, enabled() || call.getBoolean("privacyVeilEnabled", false));
        });
    }

    private void publish(PluginCall call, boolean redact) {
        if (Build.VERSION.SDK_INT < 25) { call.resolve(); return; }
        ShortcutManager manager = getContext().getSystemService(ShortcutManager.class);
        try {
            List<ShortcutInfo> items = new ArrayList<>();
            int cap = manager.getMaxShortcutCountPerActivity();
            if (books != null) {
                for (int i = 0; i < books.length() && items.size() < cap; i++) {
                    JSONObject book = books.getJSONObject(i);
                    String id = PowlShawSqlitePlugin.identifier(book.getString("bookId"));
                    String title = book.optString("title").trim();
                    String label = redact || title.isEmpty() ? "继续阅读" : "继续阅读《" + title + "》";
                    Intent intent = new Intent(getContext(), MainActivity.class).setAction(OPEN_BOOK)
                        .putExtra("bookId", id);
                    items.add(new ShortcutInfo.Builder(getContext(), "book:" + id)
                        .setShortLabel(label).setLongLabel(label).setRank(items.size()).setIntent(intent)
                        .setIcon(Icon.createWithResource(getContext(), R.mipmap.ic_launcher_round)).build());
                }
            } else if (redact) {
                for (ShortcutInfo item : manager.getDynamicShortcuts()) {
                    if (item.getId().startsWith("book:") && items.size() < cap)
                        items.add(new ShortcutInfo.Builder(getContext(), item.getId()).setIntent(item.getIntent())
                            .setShortLabel("继续阅读").setLongLabel("继续阅读").build());
                }
            } else { call.resolve(); return; }
            if (redact) {
                List<ShortcutInfo> pinned = new ArrayList<>();
                for (ShortcutInfo pin : manager.getPinnedShortcuts()) {
                    if (pin.getId().startsWith("book:") && !pin.isImmutable())
                        pinned.add(new ShortcutInfo.Builder(getContext(), pin.getId())
                            .setShortLabel("继续阅读").setLongLabel("继续阅读").build());
                }
                if (!pinned.isEmpty() && !manager.updateShortcuts(pinned)) throw new IllegalStateException();
            }
            if (!manager.setDynamicShortcuts(items)) throw new IllegalStateException();
            call.resolve();
        } catch (Exception unavailable) {
            if (redact && manager != null) {
                try { manager.removeAllDynamicShortcuts(); }
                catch (RuntimeException locked) { /* Report failure to the shell below. */ }
            }
            call.reject("Shortcuts unavailable");
        }
    }

    public void openShortcut(Intent intent) {
        String id = intent.getStringExtra("bookId");
        if (Build.VERSION.SDK_INT < 25 || id == null || !id.matches("[A-Za-z0-9_-]{1,128}") ||
            intent.getData() != null || intent.getClipData() != null || intent.getSelector() != null) return;
        // MainActivity is exported. An arbitrary explicit intent cannot select a private book.
        ShortcutManager manager = getContext().getSystemService(ShortcutManager.class);
        if (manager == null) return;
        List<ShortcutInfo> known = new ArrayList<>(manager.getDynamicShortcuts());
        known.addAll(manager.getPinnedShortcuts());
        for (ShortcutInfo shortcut : known) {
            if (shortcut.isEnabled() && ("book:" + id).equals(shortcut.getId())) {
                notifyListeners("openBook", new JSObject().put("bookId", id), true);
                return;
            }
        }
    }
}
