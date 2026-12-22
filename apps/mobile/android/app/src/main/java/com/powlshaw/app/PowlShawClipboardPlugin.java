package com.powlshaw.app;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

@CapacitorPlugin(name = "PowlShawClipboard")
public class PowlShawClipboardPlugin extends Plugin {

    private static final String PREFS_NAME = "powlshaw_clipboard_prefs";
    private static final String KEY_LAST_MEDIA_URI = "last_clipboard_media_uri";
    private static final String MEDIA_RELATIVE_DIR = Environment.DIRECTORY_PICTURES + "/PowlShaw";
    private static final String IMAGE_MIME_PNG = "image/png";
    private static final int MAX_CACHED_CLIPBOARD_IMAGES = 5;
    private static final long MAX_IMAGE_AGE_MS = 24L * 60L * 60L * 1000L;
    private static final int MAX_IMAGE_BYTES = 16 * 1024 * 1024;
    private static final int MAX_BASE64_LENGTH = (MAX_IMAGE_BYTES / 3 + 2) * 4;
    private static final AtomicInteger FILE_SEQ = new AtomicInteger(0);

    private static final String[] KNOWN_TARGET_PACKAGES = new String[] {
        "com.tencent.mobileqq",
        "com.tencent.tim",
        "com.tencent.mm",
        "com.tencent.wework",
        "com.sohu.inputmethod.sogou",
        "com.iflytek.inputmethod",
        "com.baidu.input",
        "com.google.android.inputmethod.latin",
    };

    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor(runnable -> {
        Thread thread = new Thread(runnable, "powlshaw-clipboard-io");
        thread.setDaemon(true);
        return thread;
    });

    @PluginMethod
    public void copyImage(PluginCall call) {
        String rawBase64 = call.getString("base64");
        if (rawBase64 == null || rawBase64.trim().isEmpty()) {
            call.reject("Missing base64 image data");
            return;
        }

        final String trimmed = PowlShawAndroidUtils.stripBase64DataUrlPrefix(rawBase64);
        if (trimmed.isEmpty()) {
            call.reject("Missing base64 image data");
            return;
        }
        if (trimmed.length() > MAX_BASE64_LENGTH) {
            call.reject("Image exceeds maximum allowed size (16 MB)");
            return;
        }

        final Context context = getContext();
        if (context == null) {
            call.reject("Context unavailable");
            return;
        }
        final Context appContext = context.getApplicationContext();
        final String requestedName = call.getString("filename");

        ioExecutor.execute(() -> {
            byte[] bytes;
            try {
                bytes = Base64.decode(trimmed, Base64.DEFAULT);
            } catch (IllegalArgumentException err) {
                call.reject("Invalid base64 image data", err);
                return;
            }

            if (bytes.length > MAX_IMAGE_BYTES) {
                call.reject("Image exceeds maximum allowed size (16 MB)");
                return;
            }

            // Verify complete 8-byte PNG signature before touching MediaStore, cache, or clipboard.
            if (!PowlShawAndroidUtils.isValidPngHeader(bytes)) {
                call.reject("Payload is not a valid PNG image");
                return;
            }

            // Primary path (Android 10+): write into a single-slot public MediaStore URI under
            // Pictures/PowlShaw so NTQQ / WeChat / OEM ROMs can reliably read and send pasted images
            // without requiring storage permissions or hitting private FileProvider denials.
            Uri contentUri = null;
            boolean usedMediaStore = false;
            String previousMediaUri = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                SharedPreferences prefs = appContext.getSharedPreferences(
                    PREFS_NAME,
                    Context.MODE_PRIVATE
                );
                previousMediaUri = prefs.getString(KEY_LAST_MEDIA_URI, null);
                contentUri = writeMediaStorePng(appContext, bytes);
                if (contentUri != null) {
                    usedMediaStore = true;
                }
            }

            // Fallback path (Android < 10 or MediaStore failure): FileProvider + explicit grants.
            if (contentUri == null) {
                contentUri = writeFileProviderFallbackPng(appContext, bytes, requestedName, call);
                if (contentUri == null) {
                    return;
                }
            }

            grantReadPermissionToTargets(appContext, contentUri);

            final Uri finalContentUri = contentUri;
            final boolean finalUsedMediaStore = usedMediaStore;
            final String finalPreviousMediaUri = previousMediaUri;

            // Wait on the single-threaded ioExecutor for main-thread clipboard commit so rapid
            // consecutive copies serialize cleanly and never orphan unrecorded MediaStore entries.
            final CountDownLatch latch = new CountDownLatch(1);
            final AtomicBoolean clipCommitted = new AtomicBoolean(false);
            final AtomicBoolean timedOut = new AtomicBoolean(false);
            new Handler(Looper.getMainLooper()).post(() -> {
                try {
                    if (timedOut.get()) {
                        call.reject("Clipboard commit timed out");
                        return;
                    }
                    ClipboardManager clipboard = (ClipboardManager) appContext.getSystemService(
                        Context.CLIPBOARD_SERVICE
                    );
                    if (clipboard == null) {
                        call.reject("ClipboardManager unavailable");
                        return;
                    }
                    ClipDescription description = new ClipDescription(
                        "PowlShaw Excerpt",
                        new String[] { IMAGE_MIME_PNG }
                    );
                    ClipData clip = new ClipData(description, new ClipData.Item(finalContentUri));
                    clipboard.setPrimaryClip(clip);
                    clipCommitted.set(true);
                    JSObject result = new JSObject();
                    result.put("copied", true);
                    result.put("strategy", finalUsedMediaStore ? "mediastore" : "fileprovider");
                    call.resolve(result);
                } catch (Exception err) {
                    call.reject("Failed to set primary image clip", err);
                } finally {
                    latch.countDown();
                }
            });

            boolean finished = false;
            try {
                finished = latch.await(5, TimeUnit.SECONDS);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
            if (!finished) {
                timedOut.set(true);
            }

            if (finalUsedMediaStore) {
                String nextUriString = finalContentUri.toString();
                if (finished && clipCommitted.get()) {
                    appContext
                        .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                        .edit()
                        .putString(KEY_LAST_MEDIA_URI, nextUriString)
                        .commit();
                    deleteOwnedMediaUri(finalPreviousMediaUri, nextUriString, appContext);
                } else {
                    deleteOwnedMediaUri(nextUriString, null, appContext);
                }
            }
        });
    }

    private Uri writeMediaStorePng(Context context, byte[] bytes) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return null;
        }
        ContentResolver resolver = context.getContentResolver();
        long nowMs = System.currentTimeMillis();
        String displayName = PowlShawAndroidUtils.buildMediaStoreClipboardDisplayName(
            nowMs,
            FILE_SEQ.incrementAndGet()
        );
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, displayName);
        values.put(MediaStore.Images.Media.MIME_TYPE, IMAGE_MIME_PNG);
        values.put(MediaStore.Images.Media.RELATIVE_PATH, MEDIA_RELATIVE_DIR);
        values.put(MediaStore.Images.Media.IS_PENDING, 1);

        Uri inserted = null;
        try {
            inserted = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (inserted == null) {
                return null;
            }
            try (OutputStream out = resolver.openOutputStream(inserted, "w")) {
                if (out == null) {
                    resolver.delete(inserted, null, null);
                    return null;
                }
                out.write(bytes);
                out.flush();
            }
            ContentValues readyValues = new ContentValues();
            readyValues.put(MediaStore.Images.Media.IS_PENDING, 0);
            int updated = resolver.update(inserted, readyValues, null, null);
            if (updated != 1) {
                resolver.delete(inserted, null, null);
                return null;
            }
            return inserted;
        } catch (Exception err) {
            if (inserted != null) {
                try {
                    resolver.delete(inserted, null, null);
                } catch (Exception ignored) {
                    // Best-effort cleanup of incomplete pending entry.
                }
            }
            return null;
        }
    }

    private Uri writeFileProviderFallbackPng(
        Context context,
        byte[] bytes,
        String requestedName,
        PluginCall call
    ) {
        File clipboardDir = new File(context.getCacheDir(), "clipboard");
        if (!clipboardDir.exists() && !clipboardDir.mkdirs()) {
            call.reject("Unable to create clipboard cache directory");
            return null;
        }

        String safeName =
            System.currentTimeMillis() +
            "-" +
            FILE_SEQ.incrementAndGet() +
            "-" +
            PowlShawAndroidUtils.sanitizeClipboardFilename(requestedName);
        File outFile = new File(clipboardDir, safeName);
        File tempFile = null;
        try {
            tempFile = File.createTempFile("clip-", ".tmp", clipboardDir);
            try (FileOutputStream fos = new FileOutputStream(tempFile)) {
                fos.write(bytes);
                fos.flush();
            }
            if (!tempFile.renameTo(outFile)) {
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(bytes);
                    fos.flush();
                }
                //noinspection ResultOfMethodCallIgnored
                tempFile.delete();
            }
            tempFile = null;
        } catch (Exception err) {
            if (tempFile != null) {
                //noinspection ResultOfMethodCallIgnored
                tempFile.delete();
            }
            //noinspection ResultOfMethodCallIgnored
            outFile.delete();
            call.reject("Failed to write clipboard image file", err);
            return null;
        }

        PowlShawAndroidUtils.pruneCacheDirectory(
            clipboardDir,
            MAX_CACHED_CLIPBOARD_IMAGES,
            MAX_IMAGE_AGE_MS,
            System.currentTimeMillis()
        );

        try {
            return FileProvider.getUriForFile(
                context,
                context.getPackageName() + ".fileprovider",
                outFile
            );
        } catch (Exception err) {
            //noinspection ResultOfMethodCallIgnored
            outFile.delete();
            call.reject("Failed to create FileProvider URI", err);
            return null;
        }
    }

    private void grantReadPermissionToTargets(Context context, Uri contentUri) {
        Set<String> packages = new LinkedHashSet<>();
        for (String pkg : KNOWN_TARGET_PACKAGES) {
            packages.add(pkg);
        }
        try {
            String imeComponent = Settings.Secure.getString(
                context.getContentResolver(),
                Settings.Secure.DEFAULT_INPUT_METHOD
            );
            String imePkg = PowlShawAndroidUtils.extractPackageFromImeComponent(imeComponent);
            if (imePkg != null) {
                packages.add(imePkg);
            }
        } catch (Exception ignored) {
            // Ignore restricted settings access.
        }

        String selfPkg = context.getPackageName();
        for (String pkg : packages) {
            if (pkg == null || pkg.isEmpty() || pkg.equals(selfPkg)) {
                continue;
            }
            try {
                context.grantUriPermission(pkg, contentUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) {
                // Target app may not be installed or ROM may ignore explicit MediaStore grants.
            }
        }
    }

    private void deleteOwnedMediaUri(String uriToDelete, String activeUri, Context context) {
        if (!PowlShawAndroidUtils.shouldDeletePreviousClipboardMediaUri(uriToDelete, activeUri)) {
            return;
        }
        try {
            Uri parsed = Uri.parse(uriToDelete);
            ContentResolver resolver = context.getContentResolver();
            try (
                Cursor cursor = resolver.query(
                    parsed,
                    new String[] { MediaStore.Images.Media.DISPLAY_NAME },
                    null,
                    null,
                    null
                )
            ) {
                if (cursor == null || !cursor.moveToFirst()) {
                    return;
                }
                String displayName = cursor.getString(0);
                if (!PowlShawAndroidUtils.isOwnedClipboardDisplayName(displayName)) {
                    return;
                }
            }
            resolver.delete(parsed, null, null);
        } catch (Exception ignored) {
            // Best-effort single-slot cleanup; never fail a completed clipboard copy.
        }
    }

    @Override
    protected void handleOnDestroy() {
        ioExecutor.shutdownNow();
        super.handleOnDestroy();
    }
}
