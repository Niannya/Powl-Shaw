package com.powlshaw.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.FileOutputStream;
import org.junit.Rule;
import org.junit.rules.TemporaryFolder;
import org.junit.Test;

public class PowlShawAndroidUtilsTest {
    @Rule public TemporaryFolder temporary = new TemporaryFolder();

    @Test public void coldAndWarmViewsOnlyForwardExactCallbacks() {
        String view = "android.intent.action.VIEW";
        for (String host : new String[]{"session", "oauth"}) {
            String url = "powlshaw://" + host + "/callback";
            assertTrue(PowlShawAndroidUtils.isCallback(view, url));
            assertTrue(PowlShawAndroidUtils.isCallback(view, url + "?code=a%2Bb&state=x"));
            assertFalse(PowlShawAndroidUtils.isCallback("android.intent.action.SEND", url));
            assertFalse(PowlShawAndroidUtils.isCallback(view, url + "/extra"));
        }
        for (String url : new String[]{null, "powlshaw://evil", "powlshaw://evil/callback",
            "powlshaw://session", "powlshaw://session:80/callback", "powlshaw://evil@oauth/callback",
            "powlshaw://session/%63allback", "https://oauth/callback", "content://session/callback",
            "content://provider/book.epub"}) {
            assertFalse(PowlShawAndroidUtils.isCallback(view, url));
        }
    }

    @Test
    public void stripsOptionalBase64DataUrlPrefix() {
        assertEquals(
            "iVBORw0KGgo=",
            PowlShawAndroidUtils.stripBase64DataUrlPrefix("data:image/png;base64,iVBORw0KGgo=")
        );
        assertEquals(
            "iVBORw0KGgo=",
            PowlShawAndroidUtils.stripBase64DataUrlPrefix("  DATA:IMAGE/PNG;BASE64, iVBORw0KGgo=  ")
        );
        assertEquals(
            "iVBORw0KGgo=",
            PowlShawAndroidUtils.stripBase64DataUrlPrefix("iVBORw0KGgo=")
        );
        assertEquals("", PowlShawAndroidUtils.stripBase64DataUrlPrefix(null));
    }

    @Test
    public void validatesFullEightBytePngHeader() {
        byte[] valid = new byte[] {
            (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00,
        };
        byte[] truncated = new byte[] { (byte) 0x89, 0x50, 0x4E, 0x47 };
        byte[] spoofed = new byte[] {
            (byte) 0x89, 0x50, 0x4E, 0x47, 0x00, 0x00, 0x00, 0x00,
        };
        assertTrue(PowlShawAndroidUtils.isValidPngHeader(valid));
        assertFalse(PowlShawAndroidUtils.isValidPngHeader(truncated));
        assertFalse(PowlShawAndroidUtils.isValidPngHeader(spoofed));
        assertFalse(PowlShawAndroidUtils.isValidPngHeader(null));
    }

    @Test
    public void sanitizesAndClampsClipboardFilenames() {
        assertEquals(
            "powlshaw-excerpt.png",
            PowlShawAndroidUtils.sanitizeClipboardFilename(null)
        );
        assertEquals(
            "powlshaw-excerpt.png",
            PowlShawAndroidUtils.sanitizeClipboardFilename("   ...   ")
        );
        assertEquals(
            "excerpt-card.png",
            PowlShawAndroidUtils.sanitizeClipboardFilename("../excerpt card.PNG")
        );
        String huge = "a".repeat(220) + ".png";
        String sanitized = PowlShawAndroidUtils.sanitizeClipboardFilename(huge);
        assertTrue(sanitized.endsWith(".png"));
        assertEquals(PowlShawAndroidUtils.MAX_CLIPBOARD_BASE_LENGTH + 4, sanitized.length());
    }

    @Test
    public void validatesCustomMirrorHostsStrictly() {
        assertTrue(PowlShawAndroidUtils.isValidCustomHost("powlshaw.com"));
        assertTrue(PowlShawAndroidUtils.isValidCustomHost("mirror-1.example.org"));
        assertTrue(PowlShawAndroidUtils.isValidCustomHost("LOCALHOST"));
        assertFalse(PowlShawAndroidUtils.isValidCustomHost(null));
        assertFalse(PowlShawAndroidUtils.isValidCustomHost(""));
        assertFalse(PowlShawAndroidUtils.isValidCustomHost("https://powlshaw.com"));
        assertFalse(PowlShawAndroidUtils.isValidCustomHost("evil.com/path"));
        assertFalse(PowlShawAndroidUtils.isValidCustomHost("user@evil.com"));
        assertFalse(PowlShawAndroidUtils.isValidCustomHost("-bad.example.com"));
        assertFalse(PowlShawAndroidUtils.isValidCustomHost("bad..example.com"));
        assertFalse(PowlShawAndroidUtils.isValidCustomHost(".leading.example.com"));
        assertFalse(PowlShawAndroidUtils.isValidCustomHost("trailing.example.com."));
    }

    @Test
    public void onlyIgnoresErrAbortedUnderErrorUnknown() {
        assertTrue(
            PowlShawAndroidUtils.shouldIgnoreWebViewError(-1, "net::ERR_ABORTED")
        );
        assertFalse(
            PowlShawAndroidUtils.shouldIgnoreWebViewError(-1, "net::ERR_INTERNET_DISCONNECTED")
        );
        assertFalse(
            PowlShawAndroidUtils.shouldIgnoreWebViewError(-1, "net::ERR_NETWORK_CHANGED")
        );
        assertFalse(
            PowlShawAndroidUtils.shouldIgnoreWebViewError(-1, "net::ERR_EMPTY_RESPONSE")
        );
        assertFalse(
            PowlShawAndroidUtils.shouldIgnoreWebViewError(-1, null)
        );
        assertFalse(
            PowlShawAndroidUtils.shouldIgnoreWebViewError(-2, "net::ERR_ABORTED")
        );
    }

    @Test
    public void identifiesOfflineShellAndErrorReasons() {
        assertTrue(PowlShawAndroidUtils.isLocalOfflineShellUrl("https://localhost/offline.html"));
        assertTrue(
            PowlShawAndroidUtils.isLocalOfflineShellUrl("https://localhost/offline.html#library")
        );
        assertFalse(PowlShawAndroidUtils.isLocalOfflineShellUrl("https://powlshaw.com/offline"));
        assertTrue(PowlShawAndroidUtils.isLocalShellEntryUrl("https://localhost/"));
        assertTrue(PowlShawAndroidUtils.isLocalShellEntryUrl("https://localhost/index.html"));
        assertTrue(
            PowlShawAndroidUtils.hasErrorReasonQuery(
                "https://localhost/offline.html?reason=net&code=-2&from=https%3A%2F%2Fpowlshaw.com"
            )
        );
        assertFalse(
            PowlShawAndroidUtils.hasErrorReasonQuery("https://localhost/offline.html#library")
        );
    }

    @Test
    public void extractsOnlyTheErrorNameFromDescriptions() {
        assertEquals(
            "ERR_QUIC_PROTOCOL_ERROR",
            PowlShawAndroidUtils.extractNetErrorToken("net::ERR_QUIC_PROTOCOL_ERROR")
        );
        assertEquals(
            "ERR_NAME_NOT_RESOLVED",
            PowlShawAndroidUtils.extractNetErrorToken("net::ERR_NAME_NOT_RESOLVED&from=//evil<script>")
        );
        assertEquals("", PowlShawAndroidUtils.extractNetErrorToken("<script>alert(1)</script>"));
        assertEquals("", PowlShawAndroidUtils.extractNetErrorToken(null));
    }

    @Test
    public void keepsMirrorPortsInTheOrigin() {
        assertEquals(
            "https://mirror.example.org:8443",
            PowlShawAndroidUtils.httpsOrigin("mirror.example.org", 8443)
        );
        assertEquals(
            "https://mirror.example.org",
            PowlShawAndroidUtils.httpsOrigin("mirror.example.org", -1)
        );
        assertEquals(
            "https://mirror.example.org",
            PowlShawAndroidUtils.httpsOrigin("mirror.example.org", 443)
        );
        assertEquals(
            "https://mirror.example.org",
            PowlShawAndroidUtils.httpsOrigin("mirror.example.org", 70000)
        );
    }

    @Test
    public void detectsRendererCrashLoops() {
        assertFalse(PowlShawAndroidUtils.isRepeatedCrash(0L, 5_000L, 30_000L));
        assertTrue(PowlShawAndroidUtils.isRepeatedCrash(5_000L, 20_000L, 30_000L));
        assertFalse(PowlShawAndroidUtils.isRepeatedCrash(5_000L, 35_000L, 30_000L));
    }

    @Test
    public void restoresWebPagesButNeverTheBundledShell() {
        assertTrue(PowlShawAndroidUtils.isRestorableUrl("https://powlshaw.com/reading/tower/3"));
        assertFalse(PowlShawAndroidUtils.isRestorableUrl("https://localhost/offline.html?reason=net"));
        assertFalse(PowlShawAndroidUtils.isRestorableUrl("https://localhost/"));
        assertFalse(PowlShawAndroidUtils.isRestorableUrl("about:blank"));
        assertFalse(PowlShawAndroidUtils.isRestorableUrl(null));
    }

    @Test
    public void prunesExpiredAndExcessCacheFiles() throws Exception {
        File dir = temporary.newFolder("ps-cache-prune-test");
        try {
            long now = 10_000_000L;
            long ttl = 1_000_000L;
            for (int i = 0; i < 4; i += 1) {
                File f = new File(dir, "file-" + i + ".png");
                try (FileOutputStream fos = new FileOutputStream(f)) {
                    fos.write(i);
                }
                assertTrue(f.setLastModified(i == 0 ? now - ttl - 500 : now - (4 - i) * 1000L));
            }
            int deleted = PowlShawAndroidUtils.pruneCacheDirectory(dir, 2, ttl, now);
            assertEquals(2, deleted);
            File[] left = dir.listFiles();
            assertEquals(2, left != null ? left.length : 0);
        } finally {
            File[] left = dir.listFiles();
            if (left != null) {
                for (File f : left) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
            //noinspection ResultOfMethodCallIgnored
            dir.delete();
        }
    }

    @Test
    public void validatesSingleSlotClipboardMediaUriCleanup() {
        String oldUri = "content://media/external/images/media/101";
        String newUri = "content://media/external/images/media/102";
        assertTrue(PowlShawAndroidUtils.shouldDeletePreviousClipboardMediaUri(oldUri, newUri));
        assertFalse(PowlShawAndroidUtils.shouldDeletePreviousClipboardMediaUri(newUri, newUri));
        assertFalse(PowlShawAndroidUtils.shouldDeletePreviousClipboardMediaUri(null, newUri));
        assertFalse(
            PowlShawAndroidUtils.shouldDeletePreviousClipboardMediaUri(
                "content://com.powlshaw.app.fileprovider/clipboard_images/a.png",
                newUri
            )
        );
    }

    @Test
    public void extractsImePackageSafely() {
        assertEquals(
            "com.sohu.inputmethod.sogou",
            PowlShawAndroidUtils.extractPackageFromImeComponent(
                "com.sohu.inputmethod.sogou/.SogouIME"
            )
        );
        assertEquals(
            "com.google.android.inputmethod.latin",
            PowlShawAndroidUtils.extractPackageFromImeComponent(
                "com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME"
            )
        );
        assertEquals(null, PowlShawAndroidUtils.extractPackageFromImeComponent("invalid"));
        assertEquals(null, PowlShawAndroidUtils.extractPackageFromImeComponent("bad pkg/.IME"));
        assertEquals(null, PowlShawAndroidUtils.extractPackageFromImeComponent(null));
    }

    @Test
    public void buildsUniqueMediaStoreDisplayNames() {
        String a = PowlShawAndroidUtils.buildMediaStoreClipboardDisplayName(123456L, 1);
        String b = PowlShawAndroidUtils.buildMediaStoreClipboardDisplayName(123456L, 2);
        assertTrue(PowlShawAndroidUtils.isOwnedClipboardDisplayName(a));
        assertTrue(PowlShawAndroidUtils.isOwnedClipboardDisplayName(b));
        assertFalse(PowlShawAndroidUtils.isOwnedClipboardDisplayName("IMG_001.png"));
        assertFalse(
            PowlShawAndroidUtils.shouldDeletePreviousClipboardMediaUri(
                "content://media/external/images/media/101/extra",
                "content://media/external/images/media/102"
            )
        );
        assertFalse(a.equals(b));
    }
}
