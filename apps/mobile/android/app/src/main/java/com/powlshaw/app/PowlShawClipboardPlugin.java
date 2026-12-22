package com.powlshaw.app;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

@CapacitorPlugin(name = "PowlShawClipboard")
public class PowlShawClipboardPlugin extends Plugin {

    private static final int MAX_CACHED_CLIPBOARD_IMAGES = 5;
    private static final long MAX_IMAGE_AGE_MS = 24L * 60L * 60L * 1000L;
    private static final int MAX_IMAGE_BYTES = 16 * 1024 * 1024;
    private static final int MAX_BASE64_LENGTH = (MAX_IMAGE_BYTES / 3 + 2) * 4;
    private static final AtomicInteger FILE_SEQ = new AtomicInteger(0);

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

            // Verify complete 8-byte PNG signature before touching cache or clipboard.
            if (!PowlShawAndroidUtils.isValidPngHeader(bytes)) {
                call.reject("Payload is not a valid PNG image");
                return;
            }

            File clipboardDir = new File(context.getCacheDir(), "clipboard");
            if (!clipboardDir.exists() && !clipboardDir.mkdirs()) {
                call.reject("Unable to create clipboard cache directory");
                return;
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
                return;
            }

            PowlShawAndroidUtils.pruneCacheDirectory(
                clipboardDir,
                MAX_CACHED_CLIPBOARD_IMAGES,
                MAX_IMAGE_AGE_MS,
                System.currentTimeMillis()
            );

            Uri contentUri;
            try {
                contentUri = FileProvider.getUriForFile(
                    context,
                    context.getPackageName() + ".fileprovider",
                    outFile
                );
            } catch (Exception err) {
                //noinspection ResultOfMethodCallIgnored
                outFile.delete();
                call.reject("Failed to create FileProvider URI", err);
                return;
            }

            new Handler(Looper.getMainLooper()).post(() -> {
                try {
                    ClipboardManager clipboard = (ClipboardManager) context.getSystemService(
                        Context.CLIPBOARD_SERVICE
                    );
                    if (clipboard == null) {
                        call.reject("ClipboardManager unavailable");
                        return;
                    }
                    ClipData clip = ClipData.newUri(
                        context.getContentResolver(),
                        "PowlShaw Excerpt",
                        contentUri
                    );
                    clipboard.setPrimaryClip(clip);
                    JSObject result = new JSObject();
                    result.put("copied", true);
                    call.resolve(result);
                } catch (Exception err) {
                    call.reject("Failed to set primary image clip", err);
                }
            });
        });
    }

    @Override
    protected void handleOnDestroy() {
        ioExecutor.shutdownNow();
        super.handleOnDestroy();
    }
}
