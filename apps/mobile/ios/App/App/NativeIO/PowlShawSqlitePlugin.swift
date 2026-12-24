import Foundation
import Capacitor
import SQLite3

enum NativeStore {
    enum Failure: Error { case invalidInput, sqlite, unsupported }

    static func identifier(_ value: String?) throws -> String {
        guard let value,
              value.range(of: #"\A[A-Za-z0-9_-]{1,128}\z"#, options: .regularExpression) != nil
        else { throw Failure.invalidInput }
        return value
    }

    static func partition(_ call: CAPPluginCall) throws -> URL {
        let root = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                               appropriateFor: nil, create: true)
        var url: URL
        switch call.getString("partition") {
        case "personal": url = root.appendingPathComponent("personal")
        case "account":
            let scope = try identifier(call.getString("scope"))
            url = root.appendingPathComponent("accounts").appendingPathComponent(scope)
        default: throw Failure.invalidInput
        }
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        var attributes = URLResourceValues()
        attributes.isExcludedFromBackup = true
        try url.setResourceValues(attributes)
        return url.resolvingSymlinksInPath()
    }
}

@objc(PowlShawSqlitePlugin)
public final class PowlShawSqlitePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PowlShawSqlitePlugin"
    public let jsName = "PowlShawSqlite"
    public let pluginMethods: [CAPPluginMethod] = [
        "openPartition", "execute", "query", "closePartition", "checkpointTruncate",
        "writePartitionFile", "readPartitionFile", "deletePartitionFile",
        "runFts5SecureDeleteSelfTest"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private let worker = DispatchQueue(label: "com.powlshaw.sqlite")
    private var handles: [String: OpaquePointer] = [:]
    private typealias Row = [String: Any]

    deinit {
        for db in handles.values { sqlite3_close_v2(db) }
    }

    private func submit(_ call: CAPPluginCall, _ work: @escaping () throws -> Row) {
        worker.async {
            do { call.resolve(try work()) }
            catch { call.reject("SQLite operation failed", String(describing: error)) }
        }
    }

    private func connection(_ call: CAPPluginCall) throws -> OpaquePointer {
        guard let id = call.getString("handle"), let db = handles[id] else {
            throw NativeStore.Failure.invalidInput
        }
        return db
    }

    @discardableResult
    private func run(_ db: OpaquePointer, _ sql: String, _ params: JSArray = [],
                     collect: Bool = true) throws -> [Row] {
        var prepared: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &prepared, nil) == SQLITE_OK, let stmt = prepared else {
            throw NativeStore.Failure.sqlite
        }
        defer { sqlite3_finalize(stmt) }
        guard Int(sqlite3_bind_parameter_count(stmt)) == params.count else {
            throw NativeStore.Failure.invalidInput
        }
        for (offset, value) in params.enumerated() {
            let index = Int32(offset + 1)
            let result: Int32
            switch value {
            case is NSNull: result = sqlite3_bind_null(stmt, index)
            case let text as String:
                result = sqlite3_bind_text(stmt, index, text, Int32(text.utf8.count),
                                           unsafeBitCast(-1, to: sqlite3_destructor_type.self))
            case let number as NSNumber:
                if String(cString: number.objCType) == "d" || String(cString: number.objCType) == "f" {
                    result = sqlite3_bind_double(stmt, index, number.doubleValue)
                } else {
                    result = sqlite3_bind_int64(stmt, index, number.int64Value)
                }
            default: throw NativeStore.Failure.invalidInput
            }
            guard result == SQLITE_OK else { throw NativeStore.Failure.sqlite }
        }
        var rows: [Row] = []
        while true {
            let result = sqlite3_step(stmt)
            if result == SQLITE_DONE { return rows }
            guard result == SQLITE_ROW else { throw NativeStore.Failure.sqlite }
            if !collect { continue }
            var row: Row = [:]
            for i in 0..<sqlite3_column_count(stmt) {
                let name = String(cString: sqlite3_column_name(stmt, i))
                switch sqlite3_column_type(stmt, i) {
                case SQLITE_NULL: row[name] = NSNull()
                case SQLITE_INTEGER: row[name] = sqlite3_column_int64(stmt, i)
                case SQLITE_FLOAT: row[name] = sqlite3_column_double(stmt, i)
                case SQLITE_TEXT:
                    let text = sqlite3_column_text(stmt, i)
                    let bytes = UnsafeBufferPointer(start: text, count: Int(sqlite3_column_bytes(stmt, i)))
                    row[name] = String(decoding: bytes, as: UTF8.self)
                default: throw NativeStore.Failure.unsupported
                }
            }
            rows.append(row)
        }
    }

    private func open(_ file: URL) throws -> OpaquePointer {
        var pointer: OpaquePointer?
        guard sqlite3_open_v2(file.path, &pointer, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nil) == SQLITE_OK,
              let db = pointer else {
            sqlite3_close_v2(pointer)
            throw NativeStore.Failure.sqlite
        }
        do {
            try run(db, "PRAGMA journal_mode=WAL")
            try run(db, "PRAGMA foreign_keys=ON")
            try run(db, "PRAGMA secure_delete=ON")
            try run(db, "SELECT 1 FROM main.sqlite_schema LIMIT 1")
            guard try run(db, "PRAGMA journal_mode").first?["journal_mode"] as? String == "wal",
                  try run(db, "PRAGMA foreign_keys").first?["foreign_keys"] as? Int64 == 1,
                  try run(db, "PRAGMA secure_delete").first?["secure_delete"] as? Int64 == 1
            else { throw NativeStore.Failure.unsupported }
            return db
        } catch {
            sqlite3_close_v2(db)
            throw error
        }
    }

    @objc func openPartition(_ call: CAPPluginCall) {
        submit(call) {
            var dir = try NativeStore.partition(call)
            var name = call.getString("partition") == "personal" ? "library.sqlite" : "account.sqlite"
            if let book = call.getString("bookId") {
                name = try NativeStore.identifier(book) + ".fts.sqlite"
                dir = dir.appendingPathComponent("indexes")
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            }
            let id = UUID().uuidString
            self.handles[id] = try self.open(dir.appendingPathComponent(name))
            return ["handle": id]
        }
    }

    private func statement(_ call: CAPPluginCall, query: Bool) {
        submit(call) {
            guard let sql = call.getString("sql"),
                  sql.range(of: #"(?i)^\s*(SELECT|WITH|INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|BEGIN|END|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|PRAGMA)\b"#,
                            options: .regularExpression) != nil else { throw NativeStore.Failure.invalidInput }
            let rows = try self.run(self.connection(call), sql, call.getArray("params", []), collect: query)
            return query ? ["rows": rows] : [:]
        }
    }

    @objc func execute(_ call: CAPPluginCall) { statement(call, query: false) }
    @objc func query(_ call: CAPPluginCall) { statement(call, query: true) }

    @objc func closePartition(_ call: CAPPluginCall) {
        submit(call) {
            let db = try self.connection(call)
            guard sqlite3_close(db) == SQLITE_OK else { throw NativeStore.Failure.sqlite }
            self.handles.removeValue(forKey: call.getString("handle", ""))
            return [:]
        }
    }

    private func checkpoint(_ db: OpaquePointer) throws -> Row {
        guard let row = try run(db, "PRAGMA wal_checkpoint(TRUNCATE)").first,
              row["busy"] != nil, row["log"] != nil, row["checkpointed"] != nil
        else { throw NativeStore.Failure.sqlite }
        return row
    }

    @objc func checkpointTruncate(_ call: CAPPluginCall) {
        submit(call) { try self.checkpoint(self.connection(call)) }
    }

    private func resolvePartitionPath(_ call: CAPPluginCall) throws -> URL {
        let root = try NativeStore.partition(call)
        guard let rel = call.getString("path"),
              !rel.isEmpty, !rel.hasPrefix("/"), !rel.contains("\\"), !rel.contains(".."),
              rel.range(of: #"\A[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*\z"#, options: .regularExpression) != nil
        else { throw NativeStore.Failure.invalidInput }
        let target = root.appendingPathComponent(rel).resolvingSymlinksInPath()
        let rootPrefix = root.path.hasSuffix("/") ? root.path : root.path + "/"
        guard target.path.hasPrefix(rootPrefix) else { throw NativeStore.Failure.invalidInput }
        return target
    }

    @objc func writePartitionFile(_ call: CAPPluginCall) {
        submit(call) {
            let target = try self.resolvePartitionPath(call)
            guard let text = call.getString("text") else { throw NativeStore.Failure.invalidInput }
            try FileManager.default.createDirectory(at: target.deletingLastPathComponent(),
                                                    withIntermediateDirectories: true)
            try Data(text.utf8).write(to: target, options: .atomic)
            return [:]
        }
    }

    @objc func readPartitionFile(_ call: CAPPluginCall) {
        submit(call) {
            let target = try self.resolvePartitionPath(call)
            let data = try Data(contentsOf: target)
            guard let text = String(data: data, encoding: .utf8) else {
                throw NativeStore.Failure.invalidInput
            }
            return ["text": text]
        }
    }

    @objc func deletePartitionFile(_ call: CAPPluginCall) {
        submit(call) {
            let target = try self.resolvePartitionPath(call)
            if FileManager.default.fileExists(atPath: target.path) {
                try FileManager.default.removeItem(at: target)
            }
            return [:]
        }
    }

    @objc func runFts5SecureDeleteSelfTest(_ call: CAPPluginCall) {
        submit(call) {
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".sqlite")
            let token = UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
            let versionOK = sqlite3_libversion_number() >= 3_042_000
            var report: Row = ["sqliteVersion": String(cString: sqlite3_libversion()),
                               "versionOk": versionOK, "sentinel": token, "passed": false]
            do {
                guard versionOK else { throw NativeStore.Failure.unsupported }
                let db = try self.open(file)
                defer { sqlite3_close_v2(db) }
                report["journalMode"] = "wal"
                report["foreignKeys"] = true
                report["secureDelete"] = true
                try self.run(db, "CREATE VIRTUAL TABLE fts USING fts5(body)")
                try self.run(db, "INSERT INTO fts(fts, rank) VALUES('secure-delete', 1)")
                report["fts5SecureDelete"] = true
                try self.run(db, "CREATE VIRTUAL TABLE vocab USING fts5vocab(fts,'row')")
                try self.run(db, "INSERT INTO fts(rowid,body) VALUES(1,?)", [token])
                let count = "SELECT count(*) AS n FROM vocab WHERE term=?"
                let before = try self.run(db, count, [token]).first?["n"] as? Int64
                try self.run(db, "DELETE FROM fts WHERE rowid=1")
                let wal = try self.checkpoint(db)
                let after = try self.run(db, count, [token]).first?["n"] as? Int64
                report["beforeRows"] = before
                report["residualRows"] = after
                report["checkpoint"] = wal
                report["passed"] = before == 1 && after == 0 && (wal["busy"] as? Int64) == 0
            } catch { report["error"] = String(describing: error) }
            var cleaned = true
            for suffix in ["", "-wal", "-shm", "-journal"] {
                let path = file.path + suffix
                if FileManager.default.fileExists(atPath: path) {
                    do { try FileManager.default.removeItem(atPath: path) }
                    catch { cleaned = false }
                }
            }
            report["cleaned"] = cleaned
            if !cleaned { report["passed"] = false }
            return report
        }
    }
}
