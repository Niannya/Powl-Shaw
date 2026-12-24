import Capacitor
import CryptoKit
import UIKit
import UniformTypeIdentifiers

@objc(PowlShawInboundImportPlugin)
public final class PowlShawInboundImportPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "PowlShawInboundImportPlugin"
    public let jsName = "PowlShawInboundImport"
    public let pluginMethods: [CAPPluginMethod] = [
        "pickDocument", "readStagingRange", "commitStagingToPersonal", "discardStaging"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private let io = DispatchQueue(label: "com.powlshaw.import", qos: .userInitiated)
    private let fm = FileManager.default
    private let limit = 536_870_912
    private let chunk = 64 * 1024
    private let formats = ["epub", "txt", "md", "cbz", "zip"]
    @MainActor private var pending: CAPPluginCall?

    @objc func pickDocument(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController, self.pending == nil,
                  host.presentedViewController == nil else { call.reject("Import busy", "BUSY"); return }
            let types = self.formats.compactMap { UTType(filenameExtension: $0) }
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: false)
            picker.allowsMultipleSelection = false
            picker.delegate = self
            self.pending = call
            host.present(picker, animated: true)
        }
    }

    @MainActor public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        pending?.reject("Import cancelled", "CANCELLED")
        pending = nil
    }

    @MainActor public func documentPicker(_ controller: UIDocumentPickerViewController,
                                          didPickDocumentsAt urls: [URL]) {
        guard let call = pending else { return }
        pending = nil
        receive(urls, call: call)
    }

    private func directory(_ path: String) throws -> URL {
        let root = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask,
                              appropriateFor: nil, create: true).resolvingSymlinksInPath()
        var dir = root.appendingPathComponent(path, isDirectory: true)
        guard dir.resolvingSymlinksInPath().path == dir.path else { throw NativeStore.Failure.invalidInput }
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        var attributes = URLResourceValues()
        attributes.isExcludedFromBackup = true
        try dir.setResourceValues(attributes)
        return dir
    }

    func receive(_ urls: [URL], call: CAPPluginCall? = nil) {
        io.async {
            do {
                guard urls.count == 1, let url = urls.first, url.isFileURL,
                      self.formats.contains(url.pathExtension.lowercased()) else { throw NativeStore.Failure.invalidInput }
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                let inbox = self.fm.urls(for: .documentDirectory, in: .userDomainMask)[0]
                    .appendingPathComponent("Inbox").resolvingSymlinksInPath().path + "/"
                let path = url.resolvingSymlinksInPath().path
                let home = URL(fileURLWithPath: NSHomeDirectory()).resolvingSymlinksInPath().path + "/"
                guard path.hasPrefix(inbox) || (scoped && !path.hasPrefix(home)) else {
                    throw NativeStore.Failure.invalidInput
                }
                var result: Result<[String: Any], Error>?
                var error: NSError?
                NSFileCoordinator().coordinate(readingItemAt: url, options: .withoutChanges, error: &error) { source in
                    result = Result { try self.copy(source, name: url.lastPathComponent) }
                }
                guard error == nil, let result else { throw NativeStore.Failure.invalidInput }
                let book = try result.get()
                DispatchQueue.main.async {
                    if let call { call.resolve(book) }
                    else { self.notifyListeners("importReady", data: book, retainUntilConsumed: true) }
                }
            } catch {
                DispatchQueue.main.async {
                    if let call { call.reject("Import failed", "IMPORT_FAILED") }
                    else { self.notifyListeners("importRejected", data: ["code": "USE_OPEN_DOCUMENT"],
                                                retainUntilConsumed: true) }
                }
            }
        }
    }

    private func copy(_ url: URL, name: String) throws -> [String: Any] {
        let info = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        let total = info.fileSize ?? -1
        guard info.isRegularFile == true, total <= limit else { throw NativeStore.Failure.invalidInput }
        let id = UUID().uuidString
        let part = try directory("staging").appendingPathComponent(id + ".writing")
        guard fm.createFile(atPath: part.path, contents: nil) else { throw NativeStore.Failure.invalidInput }
        var complete = false
        defer { if !complete { try? fm.removeItem(at: part) } }
        let input = try FileHandle(forReadingFrom: url)
        defer { try? input.close() }
        let output = try FileHandle(forWritingTo: part)
        defer { try? output.close() }
        var sha = SHA256()
        var count = 0
        func progress(_ bytes: Int, done: Bool) {
            let percent = done ? 100 : (total > 0 ? min(99, bytes * 100 / total) : 0)
            DispatchQueue.main.async {
                self.notifyListeners("importProgress", data: ["importId": id, "fileName": name,
                    "bytesCopied": bytes, "totalBytes": done ? bytes : total, "percent": percent])
            }
        }
        while let block = try autoreleasepool(invoking: { try input.read(upToCount: chunk) }), !block.isEmpty {
            count += block.count
            guard count <= limit else { throw NativeStore.Failure.invalidInput }
            sha.update(data: block)
            try output.write(contentsOf: block)
            if count % (4 * chunk) < block.count { progress(count, done: false) }
        }
        guard count > 0, total < 0 || count == total else { throw NativeStore.Failure.invalidInput }
        try output.synchronize()
        try fm.moveItem(at: part, to: part.deletingPathExtension().appendingPathExtension("part"))
        complete = true
        progress(count, done: true)
        return ["stagingId": id, "fileName": name, "bytes": count,
                "sha256": sha.finalize().map { String(format: "%02x", $0) }.joined()]
    }

    private func staged(_ call: CAPPluginCall) throws -> URL {
        guard let id = UUID(uuidString: call.getString("stagingId") ?? "") else {
            throw NativeStore.Failure.invalidInput
        }
        let part = try directory("staging").appendingPathComponent(id.uuidString + ".part")
        guard part.resolvingSymlinksInPath().path == part.path else { throw NativeStore.Failure.invalidInput }
        return part
    }

    @objc func readStagingRange(_ call: CAPPluginCall) {
        io.async {
            do {
                guard let offset = call.getInt("offset"), (0...self.limit).contains(offset),
                      let length = call.getInt("length"), (0...(2 * self.chunk)).contains(length)
                else { throw NativeStore.Failure.invalidInput }
                let file = try FileHandle(forReadingFrom: self.staged(call))
                defer { try? file.close() }
                let total = try file.seekToEnd()
                guard total >= UInt64(offset + length), total <= UInt64(self.limit) else {
                    throw NativeStore.Failure.invalidInput
                }
                if length == 0 {
                    call.resolve(["bytes": [Int](), "totalBytes": Int(total)])
                    return
                }
                try file.seek(toOffset: UInt64(offset))
                let bytes = try file.read(upToCount: length) ?? Data()
                guard bytes.count == length else { throw NativeStore.Failure.invalidInput }
                call.resolve(["bytes": bytes.map { Int($0) }, "totalBytes": Int(total)])
            } catch { call.reject("Import failed", "INVALID_RANGE") }
        }
    }

    @objc func commitStagingToPersonal(_ call: CAPPluginCall) {
        io.async {
            do {
                let book = try NativeStore.identifier(call.getString("bookId"))
                guard let ext = call.getString("ext"), (self.formats + ["mobi", "azw3"]).contains(ext)
                else { throw NativeStore.Failure.invalidInput }
                let target = try self.directory("personal/books").appendingPathComponent(book + "." + ext)
                try self.fm.moveItem(at: self.staged(call), to: target)
                call.resolve()
            } catch { call.reject("Import failed", "COMMIT_FAILED") }
        }
    }

    @objc func discardStaging(_ call: CAPPluginCall) {
        io.async {
            do {
                let part = try self.staged(call)
                if self.fm.fileExists(atPath: part.path) { try self.fm.removeItem(at: part) }
                call.resolve()
            } catch { call.reject("Import failed", "DISCARD_FAILED") }
        }
    }
}
