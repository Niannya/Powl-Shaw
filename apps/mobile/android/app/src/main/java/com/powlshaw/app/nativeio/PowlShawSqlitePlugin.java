package com.powlshaw.app.nativeio;

import android.content.Context;
import androidx.sqlite.SQLiteConnection;
import androidx.sqlite.SQLiteStatement;
import androidx.sqlite.driver.bundled.BundledSQLiteDriver;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

@CapacitorPlugin(name = "PowlShawSqlite")
public final class PowlShawSqlitePlugin extends Plugin {
    // A bundled connection is thread-confined. Keep even close and checkpoint on this queue.
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Map<String, SQLiteConnection> handles = new HashMap<>();

    static String identifier(String value) {
        if (value == null || !value.matches("[A-Za-z0-9_-]{1,128}")) {
            throw new IllegalArgumentException("Invalid identifier");
        }
        return value;
    }

    static File partition(Context context, PluginCall call) throws IOException {
        File root = context.getNoBackupFilesDir().getCanonicalFile();
        if ("personal".equals(call.getString("partition"))) return new File(root, "personal");
        if (!"account".equals(call.getString("partition"))) throw new IllegalArgumentException();
        return new File(root, "accounts/" + identifier(call.getString("scope")));
    }

    private interface Operation { JSObject run() throws Exception; }

    private void submit(PluginCall call, Operation operation) {
        worker.execute(() -> {
            try {
                call.resolve(operation.run());
            } catch (Exception | LinkageError error) {
                call.reject("SQLite operation failed", error.getClass().getSimpleName());
            }
        });
    }

    private SQLiteConnection connection(PluginCall call) {
        SQLiteConnection db = handles.get(call.getString("handle"));
        if (db == null) throw new IllegalStateException("Closed partition");
        return db;
    }

    private static void exec(SQLiteConnection db, String sql) {
        try (SQLiteStatement statement = db.prepare(sql)) {
            while (statement.step()) { /* consume pragma rows */ }
        }
    }

    private static String scalar(SQLiteConnection db, String sql) {
        try (SQLiteStatement statement = db.prepare(sql)) {
            if (!statement.step()) throw new IllegalStateException("Missing row");
            return statement.getText(0);
        }
    }

    private static SQLiteConnection open(File file) {
        SQLiteConnection db = new BundledSQLiteDriver().open(file.getAbsolutePath());
        try {
            exec(db, "PRAGMA journal_mode=WAL");
            exec(db, "PRAGMA foreign_keys=ON");
            exec(db, "PRAGMA secure_delete=ON");
            // Initialize the main pager even if the first statements only touch TEMP.
            exec(db, "SELECT 1 FROM main.sqlite_schema LIMIT 1");
            if (!"wal".equals(scalar(db, "PRAGMA journal_mode")) ||
                !"1".equals(scalar(db, "PRAGMA foreign_keys")) ||
                !"1".equals(scalar(db, "PRAGMA secure_delete"))) throw new IllegalStateException();
            return db;
        } catch (RuntimeException error) {
            db.close();
            throw error;
        }
    }

    @PluginMethod public void openPartition(PluginCall call) {
        submit(call, () -> {
            File root = partition(getContext(), call);
            String bookId = call.getString("bookId");
            String name = bookId == null
                ? ("personal".equals(call.getString("partition")) ? "library.sqlite" : "account.sqlite")
                : "indexes/" + identifier(bookId) + ".fts.sqlite";
            File file = new File(root, name);
            File parent = file.getParentFile();
            if (!file.getCanonicalFile().equals(file)) throw new IOException();
            if (!parent.isDirectory() && !parent.mkdirs()) throw new IOException();
            String handle = UUID.randomUUID().toString();
            handles.put(handle, open(file));
            return new JSObject().put("handle", handle);
        });
    }

    private static Object column(SQLiteStatement s, int i) {
        return switch (s.getColumnType(i)) {
            case 1 -> s.getLong(i);
            case 2 -> s.getDouble(i);
            case 3 -> s.getText(i);
            case 4 -> throw new IllegalArgumentException("Use file resources for binary data");
            default -> JSONObject.NULL;
        };
    }

    private void statement(PluginCall call, boolean query) {
        submit(call, () -> {
            SQLiteConnection db = connection(call);
            String sql = call.getString("sql", "").trim();
            // Do not allow ATTACH, DETACH or VACUUM INTO to bypass partition paths.
            if (!sql.matches("(?is)^(SELECT|WITH|INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|BEGIN|END|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|PRAGMA)\\b.*")) {
                throw new IllegalArgumentException();
            }
            JSArray values = call.getArray("params", new JSArray());
            JSArray rows = new JSArray();
            try (SQLiteStatement s = db.prepare(sql)) {
                for (int i = 0; i < values.length(); i++) {
                    Object value = values.get(i);
                    if (values.isNull(i)) s.bindNull(i + 1);
                    else if (value instanceof String text) s.bindText(i + 1, text);
                    else if (value instanceof Double d) s.bindDouble(i + 1, d);
                    else if (value instanceof Number n) s.bindLong(i + 1, n.longValue());
                    else throw new IllegalArgumentException();
                }
                while (s.step()) {
                    if (!query) continue;
                    JSObject row = new JSObject();
                    for (int i = 0; i < s.getColumnCount(); i++) row.put(s.getColumnName(i), column(s, i));
                    rows.put(row);
                }
            }
            return query ? new JSObject().put("rows", rows) : new JSObject();
        });
    }

    @PluginMethod public void execute(PluginCall call) { statement(call, false); }
    @PluginMethod public void query(PluginCall call) { statement(call, true); }

    @PluginMethod public void closePartition(PluginCall call) {
        submit(call, () -> {
            connection(call).close();
            handles.remove(call.getString("handle"));
            return new JSObject();
        });
    }

    private static JSObject checkpoint(SQLiteConnection db) {
        try (SQLiteStatement s = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)")) {
            if (!s.step()) throw new IllegalStateException();
            return new JSObject().put("busy", s.getInt(0)).put("log", s.getInt(1))
                .put("checkpointed", s.getInt(2));
        }
    }

    @PluginMethod public void checkpointTruncate(PluginCall call) {
        submit(call, () -> checkpoint(connection(call)));
    }

    private File resolvePartitionPath(PluginCall call) throws IOException {
        File root = partition(getContext(), call).getCanonicalFile();
        String rel = call.getString("path", "");
        if (rel == null || rel.isEmpty() || rel.startsWith("/") || rel.contains("\\") ||
            rel.contains("..") || rel.indexOf('\0') >= 0 ||
            !rel.matches("[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*")) {
            throw new IllegalArgumentException("Invalid partition file path");
        }
        File target = new File(root, rel).getCanonicalFile();
        String rootPrefix = root.getPath();
        if (!rootPrefix.endsWith(File.separator)) rootPrefix = rootPrefix + File.separator;
        if (!target.getPath().startsWith(rootPrefix)) {
            throw new IllegalArgumentException("Path escapes partition root");
        }
        return target;
    }

    private static void deleteRecursive(File target) throws IOException {
        if (!target.exists()) return;
        File canonicalTarget = target.getCanonicalFile();
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) {
                    // Never follow symlinks pointing outside this directory
                    File canonicalChildParent = child.getCanonicalFile().getParentFile();
                    if (canonicalChildParent != null && canonicalChildParent.equals(canonicalTarget)) {
                        deleteRecursive(child);
                    } else if (!child.delete() && child.exists()) {
                        throw new IOException("Failed to unlink " + child.getName());
                    }
                }
            }
        }
        if (!target.delete() && target.exists()) {
            throw new IOException("Failed to delete " + target.getName());
        }
    }

    @PluginMethod public void writePartitionFile(PluginCall call) {
        submit(call, () -> {
            File target = resolvePartitionPath(call);
            String text = call.getString("text");
            if (text == null) throw new IllegalArgumentException("Missing text");
            File parent = target.getParentFile();
            if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
                throw new IOException("Failed to create parent directory");
            }
            try (FileOutputStream out = new FileOutputStream(target)) {
                out.write(text.getBytes(StandardCharsets.UTF_8));
            }
            return new JSObject();
        });
    }

    @PluginMethod public void readPartitionFile(PluginCall call) {
        submit(call, () -> {
            File target = resolvePartitionPath(call);
            if (!target.isFile()) throw new IOException("File not found");
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            try (FileInputStream in = new FileInputStream(target)) {
                byte[] chunk = new byte[8192];
                int n;
                while ((n = in.read(chunk)) != -1) buffer.write(chunk, 0, n);
            }
            String text = new String(buffer.toByteArray(), StandardCharsets.UTF_8);
            return new JSObject().put("text", text);
        });
    }

    @PluginMethod public void deletePartitionFile(PluginCall call) {
        submit(call, () -> {
            File target = resolvePartitionPath(call);
            deleteRecursive(target);
            return new JSObject();
        });
    }

    @PluginMethod public void runFts5SecureDeleteSelfTest(PluginCall call) {
        submit(call, () -> {
            File file = File.createTempFile("fts-probe", ".sqlite", getContext().getCacheDir());
            JSObject report = new JSObject().put("passed", false);
            String token = UUID.randomUUID().toString().replace("-", "");
            report.put("sentinel", token);
            try (SQLiteConnection db = open(file)) {
                String version = scalar(db, "SELECT sqlite_version()");
                String[] parts = version.split("\\.");
                int major = Integer.parseInt(parts[0]);
                boolean supported = major > 3 || (major == 3 && Integer.parseInt(parts[1]) >= 45);
                report.put("sqliteVersion", version).put("versionOk", supported)
                    .put("journalMode", scalar(db, "PRAGMA journal_mode"))
                    .put("foreignKeys", true).put("secureDelete", true);
                if (!supported) return report;
                exec(db, "CREATE VIRTUAL TABLE fts USING fts5(body)");
                exec(db, "INSERT INTO fts(fts, rank) VALUES('secure-delete', 1)");
                report.put("fts5SecureDelete", true);
                exec(db, "CREATE VIRTUAL TABLE vocab USING fts5vocab(fts, 'row')");
                exec(db, "INSERT INTO fts(rowid,body) VALUES(1,'" + token + "')");
                String count = "SELECT count(*) FROM vocab WHERE term='" + token + "'";
                int before = Integer.parseInt(scalar(db, count));
                exec(db, "DELETE FROM fts WHERE rowid=1");
                JSObject wal = checkpoint(db);
                int after = Integer.parseInt(scalar(db, count));
                report.put("beforeRows", before).put("residualRows", after).put("checkpoint", wal)
                    .put("passed", before == 1 && after == 0 && wal.getInt("busy") == 0);
            } catch (Exception error) {
                report.put("passed", false).put("error", error.getClass().getSimpleName());
            } finally {
                boolean cleaned = true;
                for (String suffix : new String[]{"", "-wal", "-shm", "-journal"}) {
                    File part = new File(file.getPath() + suffix);
                    if (part.exists() && !part.delete()) cleaned = false;
                }
                report.put("cleaned", cleaned);
                if (!cleaned) report.put("passed", false);
            }
            return report;
        });
    }

    @Override protected void handleOnDestroy() {
        worker.execute(() -> {
            for (SQLiteConnection db : handles.values()) db.close();
            handles.clear();
        });
        worker.shutdown();
    }
}
