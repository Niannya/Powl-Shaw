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
import java.util.Arrays;
import java.util.Comparator;

@CapacitorPlugin(name = "PowlShawClipboard")
public class PowlShawClipboardPlugin extends Plugin {

    private static final int MAX_CACHED_CLIPBOARD_IMAGES = 5;

    private static String sanitizeFilename(String raw) {
        if (raw == null || raw.trim().isEmpty()) {
            return "powlshaw-excerpt.png";
        }
        String cleaned = raw.replaceAll("[^a-zA-Z0-9._-]+", "-");
        if (cleaned.isEmpty()) {
            cleaned = "powlshaw-excerpt.png";
        }
        if (!cleaned.toLowerCase().endsWith(".png")) {
            cleaned = cleaned + ".png";
        }
        return cleaned;
    }

    private static void pruneOldFiles(File dir) {
        File[] files = dir.listFiles();
        if (files == null || files.length <= MAX_CACHED_CLIPBOARD_IMAGES) {
            return;
        }
        Arrays.sort(files, Comparator.comparingLong(File::lastModified));
        int toDelete = files.length - MAX_CACHED_CLIPBOARD_IMAGES;
        for (int i = 0; i < toDelete; i += 1) {
            //noinspection ResultOfMethodCallIgnored
            files[i].delete();
        }
    }

    @PluginMethod
    public void copyImage(PluginCall call) {
        String base64 = call.getString("base64");
        if (base64 == null || base64.trim().isEmpty()) {
            call.reject("Missing base64 image data");
            return;
        }

        byte[] bytes;
        try {
            bytes = Base64.decode(base64, Base64.DEFAULT);
        } catch (IllegalArgumentException err) {
            call.reject("Invalid base64 image data", err);
            return;
        }

        // Verify standard PNG header magic bytes before touching cache or clipboard.
        if (
            bytes.length < 8 ||
            (bytes[0] & 0xFF) != 0x89 ||
            bytes[1] != 0x50 ||
            bytes[2] != 0x4E ||
            bytes[3] != 0x47
        ) {
            call.reject("Payload is not a valid PNG image");
            return;
        }

        Context context = getContext();
        if (context == null) {
            call.reject("Context unavailable");
            return;
        }

        File clipboardDir = new File(context.getCacheDir(), "clipboard");
        if (!clipboardDir.exists() && !clipboardDir.mkdirs()) {
            call.reject("Unable to create clipboard cache directory");
            return;
        }

        String safeName = System.currentTimeMillis() + "-" + sanitizeFilename(call.getString("filename"));
        File outFile = new File(clipboardDir, safeName);
        try (FileOutputStream fos = new FileOutputStream(outFile)) {
            fos.write(bytes);
            fos.flush();
        } catch (Exception err) {
            call.reject("Failed to write clipboard image file", err);
            return;
        }

        pruneOldFiles(clipboardDir);

        Uri contentUri;
        try {
            contentUri = FileProvider.getUriForFile(
                context,
                context.getPackageName() + ".fileprovider",
                outFile
            );
        } catch (Exception err) {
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
    }
}
