package com.powlshaw.app.nativeio;

import static org.junit.Assert.*;

import java.io.File;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.Test;

public class ReaderSessionTest {
    @Test public void renewalRequiresLiveMatchingCapability() {
        AtomicLong clock = new AtomicLong();
        ReaderSession session = new ReaderSession(new File("."), 3, true, clock::get);
        clock.set(180_000);
        assertFalse(session.renew("different", 3));
        assertFalse(session.renew(session.key, 2));
        assertTrue(session.renew(session.key, 3));
        clock.set(479_999);
        assertTrue(session.live());
        clock.incrementAndGet();
        assertFalse(session.renew(session.key, 3));
        assertFalse(session.live());
        ReaderSession replacement = new ReaderSession(new File("."), 4, true, clock::get);
        replacement.revoke();
        assertFalse(replacement.renew(replacement.key, 4));
        assertFalse(replacement.live());
    }

    @Test public void restrictsAssetPathsAndInfersTypes() {
        assertEquals("image/jpeg", ReaderSession.assetMime("pages/0001.jpg"));
        assertEquals("image/jpeg", ReaderSession.assetMime("pages/0002.jpeg"));
        assertEquals("image/png", ReaderSession.assetMime("a".repeat(161) + ".png"));
        assertEquals("image/webp", ReaderSession.assetMime("_cover.webp"));
        assertEquals("image/svg+xml", ReaderSession.assetMime("art/cover.svg"));
        assertEquals("image/gif", ReaderSession.assetMime("a.gif"));
        assertEquals("text/css", ReaderSession.assetMime("styles/a.css"));
        for (String bad : new String[]{null, "/cover.png", "a/../b.png", "a\\b.png", "a//b.png",
            "x/./p.png", "a..png", "a.png?b", "a.png.html", "a.js", "a".repeat(162) + ".png"}) {
            assertNull(ReaderSession.assetMime(bad));
        }
    }

    @Test public void communityOnlyAcceptsTheExactHttpsOrigin() {
        assertTrue(PowlShawDeviceBridgePlugin.communityUrl("https://powlshaw.com/reading?e=1"));
        for (String url : new String[]{"http://powlshaw.com", "https://powlshaw.com.evil.test",
            "https://powlshaw.com@evil.test", "https://user@powlshaw.com", "https://powlshaw.com:443",
            "https://evil.test\\@powlshaw.com", "file:///a", "javascript:alert(1)", "powlshaw://book/1"}) {
            assertFalse(PowlShawDeviceBridgePlugin.communityUrl(url));
        }
    }
}
