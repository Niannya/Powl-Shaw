package com.powlshaw.app.nativeio;

import android.app.Activity;
import android.app.ComponentCaller;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.os.Process;
import android.system.Os;
import android.system.OsConstants;
import android.system.StructStat;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.*;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.*;
import java.security.MessageDigest;
import java.util.UUID;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;

@CapacitorPlugin(name = "PowlShawInboundImport")
public final class PowlShawInboundImportPlugin extends Plugin {
    private static final int CHUNK = 64 * 1024;
    private static final long LIMIT = 536870912L;
    private static final int READ_TIMEOUT_SECONDS = 30;
    private static final String FAILURE = "Import failed";
    private final ExecutorService io = Executors.newFixedThreadPool(2);
    private final ScheduledThreadPoolExecutor timer = new ScheduledThreadPoolExecutor(1);

    @Override public void load() { timer.setRemoveOnCancelPolicy(true); }

    public void requirePicker() {
        notifyListeners("importRejected", new JSObject().put("code", "USE_OPEN_DOCUMENT"), true);
    }

    private void validate(Uri uri) {
        if (uri == null || !"content".equals(uri.getScheme()) || uri.getAuthority() == null ||
            !uri.getAuthority().matches("[A-Za-z0-9._-]+") ||
            !uri.getAuthority().equals(uri.getEncodedAuthority()) ||
            (getContext().getPackageName() + ".fileprovider").equalsIgnoreCase(uri.getAuthority())) {
            throw new SecurityException();
        }
    }

    @SuppressWarnings("deprecation")
    private Uri singleUri(Intent intent, boolean send) {
        if (intent.getSelector() != null || intent.hasExtra(Intent.EXTRA_INTENT) ||
            intent.hasExtra(Intent.EXTRA_INITIAL_INTENTS) || intent.hasExtra(Intent.EXTRA_ALTERNATE_INTENTS) ||
            (send ? intent.getData() != null : intent.hasExtra(Intent.EXTRA_STREAM))) throw new SecurityException();
        Uri uri = send ? intent.getParcelableExtra(Intent.EXTRA_STREAM) : intent.getData();
        validate(uri);
        ClipData clip = intent.getClipData();
        if (clip != null && (clip.getItemCount() != 1 || clip.getItemAt(0).getIntent() != null ||
            clip.getItemAt(0).getText() != null || clip.getItemAt(0).getHtmlText() != null ||
            !uri.equals(clip.getItemAt(0).getUri()))) throw new SecurityException();
        return uri;
    }

    public void receive(Intent intent, Object source) {
        boolean send = Intent.ACTION_SEND.equals(intent.getAction());
        if (!send && !Intent.ACTION_VIEW.equals(intent.getAction())) {
            if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction()) || intent.getData() != null) requirePicker();
            return;
        }
        Uri uri = singleUri(intent, send);
        Bundle extras = intent.getExtras();
        if (extras != null) {
            for (String key : extras.keySet()) {
                if (!Intent.EXTRA_STREAM.equals(key) && !Intent.EXTRA_TITLE.equals(key) &&
                    !Intent.EXTRA_SUBJECT.equals(key) && !Intent.EXTRA_TEXT.equals(key) &&
                    !Intent.EXTRA_REFERRER.equals(key) && !Intent.EXTRA_REFERRER_NAME.equals(key)) {
                    throw new SecurityException();
                }
                if (Intent.EXTRA_REFERRER.equals(key)) {
                    if (!(extras.get(key) instanceof Uri)) throw new SecurityException();
                } else if (!Intent.EXTRA_STREAM.equals(key) && !(extras.get(key) instanceof CharSequence)) {
                    throw new SecurityException();
                }
            }
        }
        int read = Intent.FLAG_GRANT_READ_URI_PERMISSION;
        if ((intent.getFlags() & read) == 0) throw new SecurityException();
        if (Build.VERSION.SDK_INT >= 35) {
            ComponentCaller caller = (ComponentCaller) source;
            if (caller == null || caller.checkContentUriPermission(uri, read) != PackageManager.PERMISSION_GRANTED)
                throw new SecurityException();
        }
        stage(uri, null);
    }

    @PluginMethod public void pickDocument(PluginCall call) {
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, false)
            .putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "application/epub+zip", "text/plain",
                "text/markdown", "application/zip", "application/vnd.comicbook+zip", "application/x-cbz" });
        try { startActivityForResult(call, picker, "picked"); }
        catch (RuntimeException unavailable) { call.reject(FAILURE, "PICKER_UNAVAILABLE"); }
    }

    @ActivityCallback private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK) { call.reject(FAILURE, "CANCELLED"); return; }
        try { stage(singleUri(result.getData(), false), call); }
        catch (RuntimeException invalid) { call.reject(FAILURE, "INVALID_SOURCE"); }
    }

    private static boolean same(StructStat a, StructStat b) {
        return a.st_dev == b.st_dev && a.st_ino == b.st_ino;
    }

    private long checkDescriptor(ParcelFileDescriptor pfd) throws Exception {
        StructStat st = Os.fstat(pfd.getFileDescriptor());
        if (st.st_uid == Process.myUid()) throw new SecurityException();
        if (OsConstants.S_ISFIFO(st.st_mode)) return -1;
        if (!OsConstants.S_ISREG(st.st_mode) || st.st_size > LIMIT) throw new SecurityException();

        // /proc is used only to reject private ancestry. Never reopen the provider's path.
        File target = new File(Os.readlink("/proc/self/fd/" + pfd.getFd())).getCanonicalFile();
        for (File root : new File[] { getContext().getDataDir(), getContext().getFilesDir(),
            getContext().getCacheDir(), getContext().getNoBackupFilesDir(), getContext().getCodeCacheDir() }) {
            File dir = root.getCanonicalFile();
            StructStat privateDir = Os.stat(dir.getPath());
            if (same(st, privateDir) || target.getPath().startsWith(dir.getPath() + "/")) throw new SecurityException();
            for (File parent = target.getParentFile(); parent != null; parent = parent.getParentFile()) {
                try {
                    if (same(Os.stat(parent.getPath()), privateDir)) throw new SecurityException();
                } catch (android.system.ErrnoException inaccessible) {
                    // SAF grants the fd, not necessarily traversal rights on shared storage.
                    if (inaccessible.errno != OsConstants.EACCES) throw inaccessible;
                }
            }
        }
        return st.st_size;
    }

    private File directory(String name) throws IOException {
        File root = getContext().getNoBackupFilesDir().getCanonicalFile();
        File dir = new File(root, name);
        if (!dir.equals(dir.getCanonicalFile()) || (!dir.mkdirs() && !dir.isDirectory())) throw new IOException();
        return dir;
    }

    private void fail(PluginCall call, String code) {
        if (call != null) call.reject(FAILURE, code);
        else notifyListeners("importRejected", new JSObject().put("code", code), true);
    }

    // Metadata is display-only. The provider cannot choose a path or size.
    private String displayName(Uri uri, CancellationSignal signal) {
        try (Cursor cursor = getContext().getContentResolver().query(uri,
                new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null, signal)) {
            if (cursor != null && cursor.moveToFirst()) {
                String label = cursor.getString(cursor.getColumnIndexOrThrow(OpenableColumns.DISPLAY_NAME));
                if (label != null && !label.trim().isEmpty() && label.length() <= 255) return label;
            }
        } catch (RuntimeException ignored) {
            // Some streaming providers omit OpenableColumns.
        }
        String segment = uri.getLastPathSegment();
        return segment == null || segment.length() > 255 ? "book" : segment.substring(segment.lastIndexOf('/') + 1);
    }

    private void stage(Uri uri, PluginCall call) {
        io.execute(() -> {
            String id = UUID.randomUUID().toString();
            String name;
            AtomicBoolean finished = new AtomicBoolean();
            CancellationSignal signal = new CancellationSignal();
            File temp;
            try { temp = new File(directory("staging"), id + ".writing"); }
            catch (IOException e) { fail(call, "IMPORT_FAILED"); return; }
            // CancellationSignal cancels provider open only. Close the live descriptor
            // as well to wake a blocked AutoCloseInputStream (including pipes).
            AtomicReference<ParcelFileDescriptor> active = new AtomicReference<>();
            Runnable timeout = () -> {
                if (finished.compareAndSet(false, true)) {
                    temp.delete();
                    fail(call, "READ_TIMEOUT");
                    ParcelFileDescriptor descriptor = active.get();
                    if (descriptor != null) {
                        try { descriptor.close(); } catch (IOException ignored) {}
                    }
                    signal.cancel();
                }
            };
            ScheduledFuture<?> alarm = timer.schedule(timeout, READ_TIMEOUT_SECONDS, TimeUnit.SECONDS);
            try {
                MessageDigest sha = MessageDigest.getInstance("SHA-256");
                long copied = 0;
                try (ParcelFileDescriptor pfd = getContext().getContentResolver().openFileDescriptor(uri, "r", signal)) {
                    long total = checkDescriptor(pfd);
                    active.set(pfd);
                    name = displayName(uri, signal);
                    if (finished.get() || !temp.createNewFile()) throw new IOException();
                    try (InputStream input = new ParcelFileDescriptor.AutoCloseInputStream(pfd);
                         FileOutputStream output = new FileOutputStream(temp)) {
                        byte[] buffer = new byte[CHUNK];
                        while (!finished.get()) {
                            if (total < 0) {
                                android.system.StructPollfd pipe = new android.system.StructPollfd();
                                pipe.fd = pfd.getFileDescriptor();
                                pipe.events = (short) OsConstants.POLLIN;
                                if (Os.poll(new android.system.StructPollfd[] { pipe }, READ_TIMEOUT_SECONDS * 1000) == 0) {
                                    timeout.run();
                                    throw new IOException();
                                }
                            }
                            int n = input.read(buffer);
                            if (n == -1) break;
                            if (n == 0 || (copied += n) > LIMIT || finished.get()) throw new IOException();
                            alarm.cancel(false);
                            alarm = timer.schedule(timeout, READ_TIMEOUT_SECONDS, TimeUnit.SECONDS);
                            sha.update(buffer, 0, n);
                            output.write(buffer, 0, n);
                            if (copied % (CHUNK * 4) < n) progress(id, name, copied, total, false);
                        }
                        if (copied == 0 || (total > 0 && total != copied)) throw new IOException();
                        output.getFD().sync();
                    }
                }
                StringBuilder digest = new StringBuilder();
                for (byte b : sha.digest()) digest.append(String.format("%02x", b & 255));
                if (!finished.compareAndSet(false, true)) return;
                if (!temp.renameTo(new File(temp.getParentFile(), id + ".part"))) {
                    fail(call, "IMPORT_FAILED"); return;
                }
                progress(id, name, copied, copied, true);
                JSObject result = new JSObject().put("stagingId", id).put("fileName", name)
                    .put("bytes", copied).put("sha256", digest.toString());
                if (call == null) notifyListeners("importReady", result, true);
                else call.resolve(result);
            } catch (Exception e) {
                if (finished.compareAndSet(false, true)) fail(call, "IMPORT_FAILED");
            } finally {
                alarm.cancel(false);
                temp.delete();
            }
        });
    }

    private void progress(String id, String name, long bytes, long total, boolean done) {
        notifyListeners("importProgress", new JSObject().put("importId", id).put("fileName", name)
            .put("bytesCopied", bytes).put("totalBytes", total)
            .put("percent", done ? 100 : total > 0 ? Math.min(99, bytes * 100 / total) : 0));
    }

    private File staged(PluginCall call) throws IOException {
        String id = UUID.fromString(call.getString("stagingId")).toString();
        File file = new File(directory("staging"), id + ".part");
        if (!file.equals(file.getCanonicalFile())) throw new IOException();
        return file;
    }

    @PluginMethod public void readStagingRange(PluginCall call) {
        io.execute(() -> {
            try (RandomAccessFile file = new RandomAccessFile(staged(call), "r")) {
                int offset = call.getInt("offset", -1);
                int length = call.getInt("length", -1);
                if (offset < 0 || length < 0 || length > 2 * CHUNK || (long) offset + length > file.length())
                    throw new IOException();
                byte[] bytes = new byte[length];
                file.seek(offset);
                file.readFully(bytes);
                JSONArray values = new JSONArray();
                for (byte b : bytes) values.put(b & 255);
                call.resolve(new JSObject().put("bytes", values).put("totalBytes", file.length()));
            } catch (Exception e) { call.reject(FAILURE, "INVALID_RANGE"); }
        });
    }

    @PluginMethod public synchronized void commitStagingToPersonal(PluginCall call) {
        try {
            String book = PowlShawSqlitePlugin.identifier(call.getString("bookId"));
            String ext = call.getString("ext", "");
            if (!ext.matches("epub|txt|md|cbz|zip|mobi|azw3")) throw new IOException();
            File target = new File(directory("personal/books"), book + "." + ext);
            if (target.exists() || !staged(call).renameTo(target)) throw new IOException();
            call.resolve();
        } catch (Exception e) { call.reject(FAILURE, "COMMIT_FAILED"); }
    }

    @PluginMethod public void discardStaging(PluginCall call) {
        try {
            File file = staged(call);
            if (file.exists() && !file.delete()) throw new IOException();
            call.resolve();
        } catch (Exception e) { call.reject(FAILURE, "DISCARD_FAILED"); }
    }

    @Override protected void handleOnDestroy() {
        io.shutdownNow();
        timer.shutdown();
    }
}
