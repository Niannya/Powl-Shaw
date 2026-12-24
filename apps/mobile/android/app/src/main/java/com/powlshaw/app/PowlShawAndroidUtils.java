package com.powlshaw.app;

import java.io.File;
import java.util.Arrays;
import java.util.Comparator;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pure-Java utility helpers for the PowlShaw Android shell (zero Android SDK imports)
 * so core security, filename, host validation, error routing, and cache-hygiene logic
 * can be unit-tested on any JVM without an Android device or SDK.
 */
final class PowlShawAndroidUtils {

    // Shared by cold launch and warm delivery. Match raw components, including authority
    // (no userinfo or port), so encoded lookalikes cannot enter the appUrlOpen channel.
    static boolean isCallback(String action, String data) {
        if (!"android.intent.action.VIEW".equals(action) || data == null) return false;
        try {
            java.net.URI uri = java.net.URI.create(data);
            return "powlshaw".equals(uri.getScheme()) &&
                ("session".equals(uri.getRawAuthority()) || "oauth".equals(uri.getRawAuthority())) &&
                "/callback".equals(uri.getRawPath());
        } catch (IllegalArgumentException malformed) {
            return false;
        }
    }

    static final String DEFAULT_CLIPBOARD_FILENAME = "powlshaw-excerpt.png";
    static final String CLIPBOARD_MEDIA_PREFIX = "powlshaw-clip-";
    static final int MAX_CLIPBOARD_BASE_LENGTH = 80;
    static final int MAX_HOST_LENGTH = 253;
    static final int WEBVIEW_ERROR_UNKNOWN = -1;

    private static final byte[] PNG_MAGIC = new byte[] {
        (byte) 0x89,
        0x50,
        0x4E,
        0x47,
        0x0D,
        0x0A,
        0x1A,
        0x0A,
    };

    private static final Pattern NET_ERROR_TOKEN = Pattern.compile("\\bERR_[A-Z0-9_]{2,60}\\b");
    private static final Pattern MEDIASTORE_IMAGE_ITEM_URI = Pattern.compile(
        "^content://media/external/images/media/[0-9]+$"
    );

    private PowlShawAndroidUtils() {}

    /**
     * Strips an optional leading {@code data:image/...;base64,} URL prefix if passed by JS.
     */
    static String stripBase64DataUrlPrefix(String raw) {
        if (raw == null) {
            return "";
        }
        String trimmed = raw.trim();
        if (trimmed.regionMatches(true, 0, "data:", 0, 5)) {
            int commaIdx = trimmed.indexOf(',');
            if (commaIdx >= 0) {
                return trimmed.substring(commaIdx + 1).trim();
            }
        }
        return trimmed;
    }

    /**
     * Verifies the complete 8-byte PNG signature header.
     */
    static boolean isValidPngHeader(byte[] bytes) {
        if (bytes == null || bytes.length < PNG_MAGIC.length) {
            return false;
        }
        for (int i = 0; i < PNG_MAGIC.length; i += 1) {
            if (bytes[i] != PNG_MAGIC[i]) {
                return false;
            }
        }
        return true;
    }

    /**
     * Sanitizes a caller-supplied filename for safe temp-cache storage on Android filesystems:
     * strips unsafe characters, removes leading dots/dashes, clamps base length to avoid
     * ENAMETOOLONG, and guarantees a {@code .png} extension.
     */
    static String sanitizeClipboardFilename(String raw) {
        if (raw == null || raw.trim().isEmpty()) {
            return DEFAULT_CLIPBOARD_FILENAME;
        }
        String cleaned = raw.trim().replaceAll("[^a-zA-Z0-9._-]+", "-");
        cleaned = cleaned.replaceAll("^[.-]+", "");
        cleaned = cleaned.replaceAll("[.-]+$", "");
        if (cleaned.isEmpty()) {
            return DEFAULT_CLIPBOARD_FILENAME;
        }
        if (cleaned.toLowerCase(Locale.ROOT).endsWith(".png")) {
            cleaned = cleaned.substring(0, cleaned.length() - 4);
            cleaned = cleaned.replaceAll("[.-]+$", "");
        }
        if (cleaned.isEmpty()) {
            return DEFAULT_CLIPBOARD_FILENAME;
        }
        if (cleaned.length() > MAX_CLIPBOARD_BASE_LENGTH) {
            cleaned = cleaned.substring(0, MAX_CLIPBOARD_BASE_LENGTH).replaceAll("[.-]+$", "");
        }
        if (cleaned.isEmpty()) {
            return DEFAULT_CLIPBOARD_FILENAME;
        }
        return cleaned + ".png";
    }

    /**
     * Strictly validates a custom mirror hostname before persisting or auto-loading it.
     * Rejects schemes, paths, whitespace, credentials, empty labels, leading/trailing dots
     * or hyphens, and oversized names.
     */
    static boolean isValidCustomHost(String rawHost) {
        if (rawHost == null) {
            return false;
        }
        String host = rawHost.trim().toLowerCase(Locale.ROOT);
        if (host.isEmpty() || host.length() > MAX_HOST_LENGTH) {
            return false;
        }
        if (host.startsWith(".") || host.endsWith(".") || host.contains("..")) {
            return false;
        }
        String[] labels = host.split("\\.", -1);
        for (String label : labels) {
            if (label.isEmpty() || label.length() > 63) {
                return false;
            }
            if (label.startsWith("-") || label.endsWith("-")) {
                return false;
            }
            for (int i = 0; i < label.length(); i += 1) {
                char ch = label.charAt(i);
                boolean isAlnum = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
                if (!isAlnum && ch != '-') {
                    return false;
                }
            }
        }
        return true;
    }

    /**
     * Returns {@code true} only for benign aborted navigations (e.g. rapid link taps or
     * policy-cancelled redirects) where Chromium reports {@code ERROR_UNKNOWN (-1)} with
     * {@code ERR_ABORTED}. Real connectivity failures mapped to {@code ERROR_UNKNOWN}
     * ({@code ERR_INTERNET_DISCONNECTED}, {@code ERR_NETWORK_CHANGED}, {@code ERR_EMPTY_RESPONSE},
     * {@code ERR_QUIC_PROTOCOL_ERROR}, etc.) return {@code false} so they route to offline.html.
     */
    static boolean shouldIgnoreWebViewError(int errorCode, String description) {
        if (errorCode != WEBVIEW_ERROR_UNKNOWN) {
            return false;
        }
        if (description == null || description.isEmpty()) {
            return false;
        }
        return description.toUpperCase(Locale.ROOT).contains("ERR_ABORTED");
    }

    /**
     * Reduces Chromium's error description (e.g. {@code net::ERR_NAME_NOT_RESOLVED}) to its bare
     * {@code ERR_*} name, or an empty string. Nothing else from the description may reach the page.
     */
    static String extractNetErrorToken(String description) {
        if (description == null) {
            return "";
        }
        Matcher matcher = NET_ERROR_TOKEN.matcher(description);
        return matcher.find() ? matcher.group() : "";
    }

    /** Builds the origin of a saved mirror; {@code port} is {@code -1} when the address had none. */
    static String httpsOrigin(String host, int port) {
        boolean isCustomPort = port > 0 && port <= 65535 && port != 443;
        return "https://" + host + (isCustomPort ? ":" + port : "");
    }

    /** {@code true} when a renderer crash follows the previous one closely enough to be a loop. */
    static boolean isRepeatedCrash(long previousAtMs, long nowMs, long windowMs) {
        return previousAtMs > 0 && nowMs >= previousAtMs && nowMs - previousAtMs < windowMs;
    }

    /** Only real web pages are worth reopening after the process was killed, never the bundled shell. */
    static boolean isRestorableUrl(String url) {
        if (url == null) {
            return false;
        }
        boolean isWeb = url.startsWith("https://") || url.startsWith("http://");
        return isWeb && !url.startsWith("https://localhost/");
    }

    /**
     * Returns {@code true} when {@code url} points to the bundled Android offline center page.
     */
    static boolean isLocalOfflineShellUrl(String url) {
        if (url == null || url.isEmpty()) {
            return false;
        }
        return url.startsWith("https://localhost/offline.html");
    }

    /**
     * Returns {@code true} when {@code url} points to any bundled local Capacitor shell entry.
     */
    static boolean isLocalShellEntryUrl(String url) {
        if (url == null || url.isEmpty()) {
            return false;
        }
        return (
            isLocalOfflineShellUrl(url) ||
            url.startsWith("https://localhost/index.html") ||
            url.equals("https://localhost/")
        );
    }

    /**
     * Returns {@code true} when {@code offline.html} was opened due to a network/HTTP outage
     * (so Back should minimize the app instead of looping back into the broken remote page).
     */
    static boolean hasErrorReasonQuery(String url) {
        if (url == null) {
            return false;
        }
        int qIdx = url.indexOf('?');
        if (qIdx < 0) {
            return false;
        }
        int hashIdx = url.indexOf('#', qIdx);
        String query = hashIdx >= 0 ? url.substring(qIdx + 1, hashIdx) : url.substring(qIdx + 1);
        for (String part : query.split("&")) {
            if (part.startsWith("reason=") && part.length() > "reason=".length()) {
                return true;
            }
        }
        return false;
    }

    /**
     * Returns {@code true} only when {@code previousUri} is a safe, distinct MediaStore image URI
     * that we previously created for the single-slot clipboard cache (so cleanup can never delete
     * arbitrary user gallery photos or the freshly written clip URI).
     */
    static boolean shouldDeletePreviousClipboardMediaUri(String previousUri, String currentUri) {
        if (previousUri == null || previousUri.isEmpty()) {
            return false;
        }
        if (previousUri.equals(currentUri)) {
            return false;
        }
        return MEDIASTORE_IMAGE_ITEM_URI.matcher(previousUri).matches();
    }

    static boolean isOwnedClipboardDisplayName(String displayName) {
        return (
            displayName != null &&
            displayName.startsWith(CLIPBOARD_MEDIA_PREFIX) &&
            displayName.endsWith(".png")
        );
    }

    /**
     * Extracts the package name from Android's {@code DEFAULT_INPUT_METHOD} setting
     * (e.g. {@code com.sohu.inputmethod.sogou/.SogouIME} -> {@code com.sohu.inputmethod.sogou}).
     */
    static String extractPackageFromImeComponent(String component) {
        if (component == null) {
            return null;
        }
        String trimmed = component.trim();
        int slash = trimmed.indexOf('/');
        String pkg = slash > 0 ? trimmed.substring(0, slash) : trimmed;
        if (pkg.isEmpty() || pkg.length() > 160) {
            return null;
        }
        for (int i = 0; i < pkg.length(); i += 1) {
            char ch = pkg.charAt(i);
            boolean ok =
                (ch >= 'a' && ch <= 'z') ||
                (ch >= 'A' && ch <= 'Z') ||
                (ch >= '0' && ch <= '9') ||
                ch == '.' ||
                ch == '_';
            if (!ok) {
                return null;
            }
        }
        return pkg.contains(".") ? pkg : null;
    }

    /**
     * Builds a unique MediaStore PNG filename for the single-slot clipboard image so messaging apps
     * such as QQ never reuse a stale cached preview thumbnail.
     */
    static String buildMediaStoreClipboardDisplayName(long nowMs, int seq) {
        return CLIPBOARD_MEDIA_PREFIX + Math.max(0L, nowMs) + "-" + Math.max(0, seq) + ".png";
    }

    /**
     * Cleans stale temporary cache files: removes regular files older than {@code maxAgeMs}
     * first, then trims oldest remaining files down to {@code maxFiles}.
     *
     * @return number of files deleted
     */
    static int pruneCacheDirectory(File dir, int maxFiles, long maxAgeMs, long nowMs) {
        if (dir == null || !dir.isDirectory()) {
            return 0;
        }
        File[] rawEntries = dir.listFiles();
        if (rawEntries == null || rawEntries.length == 0) {
            return 0;
        }
        int deleted = 0;
        File[] remaining = new File[rawEntries.length];
        int remainingCount = 0;
        for (File entry : rawEntries) {
            if (entry == null || !entry.isFile()) {
                continue;
            }
            long ageMs = nowMs - entry.lastModified();
            if (maxAgeMs > 0 && ageMs > maxAgeMs) {
                if (entry.delete()) {
                    deleted += 1;
                    continue;
                }
            }
            remaining[remainingCount++] = entry;
        }
        int cap = Math.max(0, maxFiles);
        if (remainingCount <= cap) {
            return deleted;
        }
        File[] live = Arrays.copyOf(remaining, remainingCount);
        Arrays.sort(live, Comparator.comparingLong(File::lastModified));
        int toDelete = live.length - cap;
        for (int i = 0; i < toDelete; i += 1) {
            if (live[i].delete()) {
                deleted += 1;
            }
        }
        return deleted;
    }
}
