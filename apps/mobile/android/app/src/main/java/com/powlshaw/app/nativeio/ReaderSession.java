package com.powlshaw.app.nativeio;

import android.content.res.AssetManager;
import android.os.SystemClock;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.LongSupplier;

/** Only the normalized output of the chapter sanitizer belongs under books/<id>/. */
final class ReaderSession {
    static final String ORIGIN = "https://psreader.androidplatform.net";
    static final String SHELL = "https://localhost";
    static final long TTL_MS = 5 * 60_000;
    static final String BOOK_CSP = "default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; sandbox allow-same-origin";
    final String key = UUID.randomUUID().toString();
    final String nonce = UUID.randomUUID().toString();
    final int generation;
    final boolean isolated;
    final String prefix;
    final String controller;
    private final File book;
    private final LongSupplier clock;
    private volatile long expires;
    private volatile boolean revoked;

    ReaderSession(File book, int generation, boolean isolated) {
        this(book, generation, isolated, SystemClock::elapsedRealtime);
    }

    ReaderSession(File book, int generation, boolean isolated, LongSupplier clock) {
        this.clock = clock;
        expires = clock.getAsLong() + TTL_MS;
        this.book = book;
        this.generation = generation;
        this.isolated = isolated;
        prefix = "/res/" + key + "/" + generation + "/";
        controller = ORIGIN + prefix + "_controller";
    }

    boolean live() { return !revoked && clock.getAsLong() < expires; }
    // Called on the same UI thread as revoke(). Never renew a deadline already reached.
    boolean renew(String id, int gen) {
        long now = clock.getAsLong();
        if (revoked || now >= expires || !key.equals(id) || generation != gen) return false;
        expires = now + TTL_MS;
        return true;
    }
    void revoke() { revoked = true; }
    boolean owns(String id, int gen) { return key.equals(id) && generation == gen; }
    boolean matches(String id, int gen) { return owns(id, gen) && live(); }

    static WebResourceResponse denied() {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("Access-Control-Allow-Origin", SHELL);
        headers.put("Content-Security-Policy", BOOK_CSP);
        return new WebResourceResponse("text/html", "UTF-8", 404, "Not Found", headers,
            new ByteArrayInputStream("<body data-reader-error>".getBytes(StandardCharsets.UTF_8)));
    }

    static String assetMime(String path) {
        if (path == null || path.contains("..") || path.contains("//") || path.contains("/./") ||
            !path.matches("[a-zA-Z0-9_-][a-zA-Z0-9_/.-]{0,160}\\.(?:png|jpe?g|webp|gif|svg|css)")) return null;
        return mime(path);
    }

    private static String mime(String path) {
        return switch (path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT)) {
            case "html", "xhtml", "htm" -> "text/html";
            case "jpg", "jpeg" -> "image/jpeg";
            case "svg" -> "image/svg+xml";
            case "css" -> "text/css";
            case "png" -> "image/png";
            case "gif" -> "image/gif";
            case "webp" -> "image/webp";
            case "avif" -> "image/avif";
            case "woff2" -> "font/woff2";
            case "ttf" -> "font/ttf";
            case "otf" -> "font/otf";
            default -> null;
        };
    }

    WebResourceResponse resource(String path, AssetManager assets) {
        if (!live() || !path.startsWith(prefix)) return denied();
        String name = path.substring(prefix.length());
        if (name.length() > 1024 || !name.matches("[a-zA-Z0-9_-][a-zA-Z0-9_./-]*") ||
            name.contains("..") || name.contains("//")) return denied();
        boolean trusted = name.equals("_controller");
        String type = trusted ? "text/html" : mime(name);
        if (type == null || ((type.startsWith("image/") && !type.equals("image/avif") ||
            type.equals("text/css")) && assetMime(name) == null)) return denied();
        InputStream data;
        String policy = BOOK_CSP;
        try {
            if (trusted) {
                policy = "default-src 'none'; script-src 'nonce-" + nonce +
                    "'; frame-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors " + SHELL;
                data = new ByteArrayInputStream(ReaderController.html(this).getBytes(StandardCharsets.UTF_8));
            } else if (name.startsWith("fonts/") && type.startsWith("font/")) {
                data = assets.open("public/" + name, AssetManager.ACCESS_STREAMING);
            } else {
                // The partition root is already canonical. Reject symlinks below it.
                File file = new File(book, name);
                if (!file.getCanonicalFile().equals(file.getAbsoluteFile()) || !file.isFile()) return denied();
                data = new FileInputStream(file);
            }
        } catch (IOException ignored) {
            return denied();
        }
        Map<String, String> headers = new HashMap<>();
        headers.put("Content-Security-Policy", policy);
        headers.put("Access-Control-Allow-Origin", SHELL);
        headers.put("Cache-Control", "no-store");
        headers.put("Referrer-Policy", "no-referrer");
        headers.put("X-Content-Type-Options", "nosniff");
        return new WebResourceResponse(type, type.equals("text/html") ? "UTF-8" : null, 200, "OK",
            headers, new FilterInputStream(data) {
                @Override public int read() throws IOException {
                    return live() ? super.read() : -1;
                }
                @Override public int read(byte[] b, int offset, int length) throws IOException {
                    return live() ? super.read(b, offset, Math.min(length, 65536)) : -1;
                }
            });
    }
}
