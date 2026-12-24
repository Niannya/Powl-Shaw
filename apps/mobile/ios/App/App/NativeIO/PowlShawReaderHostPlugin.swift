import Capacitor
import Foundation
import UIKit
import WebKit

private enum ReaderFiles {
    static let limit = 10 * 1024 * 1024
    static let types = ["html": "text/html", "htm": "text/html", "xhtml": "text/html",
                        "jpeg": "image/jpeg", "jpg": "image/jpeg", "png": "image/png",
                        "gif": "image/gif", "avif": "image/avif", "webp": "image/webp",
                        "svg": "image/svg+xml", "css": "text/css",
                        "woff2": "font/woff2", "otf": "font/otf", "ttf": "font/ttf"]

    static func assetMime(_ path: String) -> String? {
        guard !path.contains(".."), !path.contains("//"), !path.contains("/./"),
              path.range(of: #"\A[a-zA-Z0-9_-][a-zA-Z0-9_/.-]{0,160}\.(?:png|jpe?g|webp|gif|svg|css)\z"#,
                         options: .regularExpression) != nil else { return nil }
        return types[(path as NSString).pathExtension]
    }

    static func child(_ root: URL, _ name: String) throws -> URL {
        let url = root.appendingPathComponent(name)
        guard (try? FileManager.default.destinationOfSymbolicLink(atPath: url.path)) == nil,
              url.resolvingSymlinksInPath().path == url.path else { throw NativeStore.Failure.invalidInput }
        return url
    }

    static func book(_ call: CAPPluginCall) throws -> URL {
        let id = try NativeStore.identifier(call.getString("bookId"))
        let root = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                               appropriateFor: nil, create: true).resolvingSymlinksInPath()
        // Validate before NativeStore creates and resolves the partition.
        let partition: URL
        switch call.getString("partition") {
        case "personal": partition = try child(root, "personal")
        case "account": partition = try child(child(root, "accounts"), NativeStore.identifier(call.getString("scope")))
        default: throw NativeStore.Failure.invalidInput
        }
        guard try NativeStore.partition(call).path == partition.path else { throw NativeStore.Failure.invalidInput }
        return try child(child(partition, "books"), id)
    }

    static func asset(_ call: CAPPluginCall, write: Bool) throws {
        guard let path = call.getString("path"), let mime = assetMime(path),
              mime == call.getString("mimeType") else { throw NativeStore.Failure.invalidInput }
        var file = try book(call)
        for name in path.split(separator: "/") { file = try child(file, String(name)) }
        if write {
            guard let encoded = call.getString("base64"), encoded.utf8.count <= (limit + 2) / 3 * 4,
                  let data = Data(base64Encoded: encoded), data.count <= limit
            else { throw NativeStore.Failure.invalidInput }
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: file, options: .atomic)
            call.resolve(["bytes": data.count, "urlPath": path])
        } else {
            let info = try file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
            guard info.isRegularFile == true, let size = info.fileSize, size <= limit
            else { throw NativeStore.Failure.invalidInput }
            let data = try Data(contentsOf: file, options: .mappedIfSafe)
            guard data.count <= limit else { throw NativeStore.Failure.invalidInput }
            call.resolve(["dataUrl": "data:\(mime);base64," + data.base64EncodedString()])
        }
    }
}

/// Owned only by the isolated WebView. No handler is installed on the Capacitor origin.
@MainActor
private final class ReaderResources: NSObject, WKURLSchemeHandler {
    let key = UUID().uuidString
    let generation: Int
    let book: URL
    static let ttlMs = 300_000
    private var expires = ProcessInfo.processInfo.systemUptime + Double(ReaderResources.ttlMs) / 1000
    private var revoked = false
    private var transfers: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(book: URL, generation: Int) {
        self.book = book
        self.generation = generation
        super.init()
    }

    var base: String { "psreader://app/res/\(key)/\(generation)/" }
    var live: Bool { !revoked && ProcessInfo.processInfo.systemUptime < expires }
    func matches(_ id: String?, _ gen: Int?) -> Bool { live && key == id && generation == gen }

    func renew(_ id: String?, _ gen: Int?) -> Bool {
        let now = ProcessInfo.processInfo.systemUptime
        guard !revoked, now < expires, key == id, generation == gen else { return false }
        expires = now + Double(Self.ttlMs) / 1000
        return true
    }

    func invalidate() {
        revoked = true
        for task in transfers.values { task.cancel() }
        transfers.removeAll()
    }

    func resolve(_ url: URL) -> (URL, String)? {
        guard live, url.absoluteString.hasPrefix(base) else { return nil }
        let path = String(url.absoluteString.dropFirst(base.count))
        guard path.range(of: #"\A[A-Za-z0-9_-][A-Za-z0-9_./-]{0,1023}\z"#, options: .regularExpression) != nil,
              !path.contains(".."), !path.contains("//"), let mime = ReaderFiles.types[url.pathExtension.lowercased()]
        else { return nil }
        if (mime.hasPrefix("image/") && mime != "image/avif") || mime == "text/css" {
            guard ReaderFiles.assetMime(path) == mime else { return nil }
        }
        var root = book
        if path.hasPrefix("fonts/"), mime.hasPrefix("font/") {
            guard let bundle = Bundle.main.resourceURL else { return nil }
            root = bundle.appendingPathComponent("public").resolvingSymlinksInPath()
        }
        let file = root.appendingPathComponent(path)
        guard file.resolvingSymlinksInPath().path == file.path else { return nil }
        return (file, mime)
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard task.request.httpMethod == "GET", let url = task.request.url,
              let (file, mime) = resolve(url) else {
            task.didFailWithError(URLError(.noPermissionsToReadFile))
            return
        }
        let headers = [
            "Content-Type": mime == "text/html" ? "text/html; charset=utf-8" : mime,
            "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
            "Access-Control-Allow-Origin": "capacitor://localhost",
            "Content-Security-Policy": "default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'"
        ]
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: headers)
        else { task.didFailWithError(URLError(.badServerResponse)); return }
        let id = ObjectIdentifier(task as AnyObject)
        transfers[id] = Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.transfers[id] = nil }
            do {
                let handle = try FileHandle(forReadingFrom: file)
                defer { try? handle.close() }
                guard !Task.isCancelled, self.live else { return }
                task.didReceive(response)
                while !Task.isCancelled && self.live {
                    let data = try await Task.detached { try handle.read(upToCount: 65536) }.value
                    guard !Task.isCancelled, self.live else { return }
                    guard let data, !data.isEmpty else { task.didFinish(); return }
                    task.didReceive(data)
                }
            } catch {
                if !Task.isCancelled && self.live { task.didFailWithError(URLError(.cannotOpenFile)) }
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        transfers.removeValue(forKey: ObjectIdentifier(task as AnyObject))?.cancel()
    }
}

/// Use A′ for WebKit custom schemes. Never accept "null" as an authenticated frame origin.
@objc(PowlShawReaderHostPlugin)
public final class PowlShawReaderHostPlugin: CAPPlugin, CAPBridgedPlugin, WKNavigationDelegate {
    public let identifier = "PowlShawReaderHostPlugin"
    public let jsName = "PowlShawReaderHost"
    public let pluginMethods: [CAPPluginMethod] = [
        "stageChapter", "stageAsset", "readAssetDataUrl", "setViewportInsets", "renewSession",
        "openSession", "closeSession", "sendCommand", "runSecurityProbe"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private let files = DispatchQueue(label: "com.powlshaw.reader.files")
    @MainActor private var expiry: Task<Void, Never>?
    @MainActor private var viewport: [NSLayoutConstraint] = []
    @MainActor private var resources: ReaderResources?
    @MainActor private var reader: WKWebView?
    @MainActor private var veil: PrivacyVeilManager?
    @MainActor private var generation = 0
    @MainActor private var seq = 0
    @MainActor private var ack = 0
    @MainActor private var revision = 0
    @MainActor private var expected: URL?

    @MainActor private func emit(_ type: String, code: String? = nil) {
        guard let resources, resources.live else { return }
        var payload = ["type": type]
        if let code { payload["code"] = code }
        seq += 1
        notifyListeners("readerEvent", data: [
            "protocol": 1, "sessionId": resources.key, "generation": resources.generation,
            "seq": seq, "ackSeq": ack, "appearanceRevision": revision, "payload": payload
        ])
    }

    @MainActor private func invalidate(expired: Bool = false) {
        guard let resources else { return }
        expiry?.cancel()
        expiry = nil
        NSLayoutConstraint.deactivate(viewport)
        viewport.removeAll()
        resources.invalidate()
        reader?.navigationDelegate = nil
        reader?.stopLoading()
        reader?.removeFromSuperview()
        reader = nil
        expected = nil
        self.resources = nil
        notifyListeners("sessionClosed", data: ["sessionKey": resources.key, "generation": resources.generation, "expired": expired])
    }

    @MainActor private func scheduleExpiry(_ handler: ReaderResources) {
        expiry?.cancel()
        expiry = Task { @MainActor [weak self, weak handler] in
            do { try await Task.sleep(nanoseconds: UInt64(ReaderResources.ttlMs) * 1_000_000) }
            catch { return }
            guard let self, let handler, self.resources === handler, !handler.live else { return }
            self.invalidate(expired: true)
        }
    }

    @objc func renewSession(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let handler = self.resources, handler.renew(call.getString("sessionKey"), call.getInt("generation"))
            else { call.reject("Inactive reader", "SESSION_EXPIRED"); return }
            self.scheduleExpiry(handler)
            call.resolve(["sessionKey": handler.key, "generation": handler.generation, "ttlMs": ReaderResources.ttlMs])
        }
    }

    @objc func stageAsset(_ call: CAPPluginCall) { asset(call, write: true) }
    @objc func readAssetDataUrl(_ call: CAPPluginCall) { asset(call, write: false) }

    private func asset(_ call: CAPPluginCall, write: Bool) {
        DispatchQueue.main.async {
            guard self.webView?.url?.scheme == "capacitor", self.webView?.url?.host == "localhost"
            else { call.reject("Untrusted origin"); return }
            self.files.async {
                do { try ReaderFiles.asset(call, write: write) }
                catch { call.reject("Invalid or unavailable reader file") }
            }
        }
    }

    @MainActor private func layoutReader(_ view: WKWebView, shell: WKWebView, values: JSObject?) throws {
        let constraints: [NSLayoutConstraint]
        if let values {
            func edge(_ key: String) throws -> CGFloat {
                guard let number = values[key] as? NSNumber, (0...100000).contains(number.doubleValue)
                else { throw NativeStore.Failure.invalidInput }
                return CGFloat(number.doubleValue)
            }
            constraints = try [
                view.topAnchor.constraint(equalTo: shell.topAnchor, constant: edge("top")),
                view.bottomAnchor.constraint(equalTo: shell.bottomAnchor, constant: -edge("bottom")),
                view.leftAnchor.constraint(equalTo: shell.leftAnchor, constant: edge("left")),
                view.rightAnchor.constraint(equalTo: shell.rightAnchor, constant: -edge("right"))
            ]
        } else {
            let safe = shell.safeAreaLayoutGuide
            constraints = [
                view.topAnchor.constraint(equalTo: safe.topAnchor, constant: 52),
                view.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -56),
                view.leftAnchor.constraint(equalTo: safe.leftAnchor),
                view.rightAnchor.constraint(equalTo: safe.rightAnchor)
            ]
        }
        NSLayoutConstraint.deactivate(viewport)
        viewport = constraints
        NSLayoutConstraint.activate(viewport)
    }

    @objc func setViewportInsets(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let view = self.reader, let shell = self.webView, self.resources?.live == true
            else { call.reject("No standalone reader"); return }
            do {
                try self.layoutReader(view, shell: shell, values: call.jsObjectRepresentation)
                call.resolve()
            } catch { call.reject("Invalid viewport insets") }
        }
    }

    @objc func stageChapter(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.webView?.url?.scheme == "capacitor",
                  self.webView?.url?.host == "localhost",
                  let book = try? ReaderFiles.book(call),
                  let path = call.getString("path"),
                  let html = call.getString("html"),
                  path.range(of: #"\A[A-Za-z0-9_-][A-Za-z0-9_.-]{0,120}\.(?:x?html|htm)\z"#, options: .regularExpression) != nil,
                  !path.contains(".."), html.utf8.count <= 2 * 1024 * 1024 else {
                call.reject("Invalid chapter payload")
                return
            }
            do {
                let target = try ReaderFiles.child(book, path)
                try FileManager.default.createDirectory(at: book, withIntermediateDirectories: true)
                let data = Data(html.utf8)
                try data.write(to: target, options: .atomic)
                call.resolve(["bytes": data.count])
            } catch {
                call.reject("Unable to stage chapter")
            }
        }
    }

    @objc func openSession(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let shell = self.webView, let parent = shell.superview,
                  let book = try? ReaderFiles.book(call) else {
                call.reject("Invalid reader session")
                return
            }
            self.invalidate()
            self.generation += 1
            self.seq = 0
            self.ack = 0
            self.revision = 0
            let handler = ReaderResources(book: book, generation: self.generation)
            self.resources = handler
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            config.defaultWebpagePreferences.allowsContentJavaScript = false
            config.setURLSchemeHandler(handler, forURLScheme: "psreader")
            let view = WKWebView(frame: .zero, configuration: config)
            view.translatesAutoresizingMaskIntoConstraints = false
            view.scrollView.contentInsetAdjustmentBehavior = .never
            view.navigationDelegate = self
            view.allowsLinkPreview = false
            self.reader = view
            parent.addSubview(view)
            do {
                try self.layoutReader(view, shell: shell, values: call.getObject("insets"))
            } catch {
                self.invalidate()
                call.reject("Invalid viewport insets")
                return
            }
            self.scheduleExpiry(handler)
            if let scene = shell.window?.windowScene {
                if self.veil == nil { self.veil = PrivacyVeilManager() }
                self.veil?.attach(to: scene)
            }
            call.resolve(["sessionKey": handler.key, "generation": handler.generation, "plan": "A-prime",
                          "baseUrl": handler.base, "controllerUrl": "", "nonce": UUID().uuidString, "ttlMs": ReaderResources.ttlMs])
            self.emit("ready")
        }
    }

    @objc func sendCommand(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.resources?.live == false {
                self.invalidate(expired: true)
                call.reject("Inactive reader", "SESSION_EXPIRED")
                return
            }
            guard let handler = self.resources, let view = self.reader, call.getInt("protocol") == 1,
                  handler.matches(call.getString("sessionId"), call.getInt("generation")),
                  let seq = call.getInt("seq"), seq > self.ack,
                  let payload = call.getObject("payload"), let type = payload["type"] as? String
            else { call.reject("Inactive reader"); return }
            self.ack = seq
            switch type {
            case "open", "navigate":
                let position = payload["position"] as? JSObject
                let path = position?["spineItemId"] as? String ?? "index.html"
                guard let url = URL(string: handler.base + path), handler.resolve(url)?.1 == "text/html"
                else { call.reject("Invalid chapter"); return }
                self.expected = url
                view.load(URLRequest(url: url))
            case "turn":
                let dy = view.bounds.height * ((payload["direction"] as? String) == "next" ? 1 : -1)
                let scroll = view.scrollView
                let y = max(0, min(scroll.contentOffset.y + dy, scroll.contentSize.height - view.bounds.height))
                scroll.setContentOffset(CGPoint(x: 0, y: y), animated: false)
            case "layout":
                guard let revision = call.getInt("appearanceRevision"), revision >= self.revision,
                      let size = payload["fontSize"] as? NSNumber, (8...96).contains(size.doubleValue)
                else { call.reject("Invalid layout"); return }
                self.revision = revision
                view.pageZoom = CGFloat(size.doubleValue / 18)
                self.emit("layoutApplied")
            case "suspend": view.isHidden = true
            case "resume": view.isHidden = false
            case "destroy": self.invalidate()
            default: self.emit("error", code: "unsupported")
            }
            call.resolve()
        }
    }

    @objc func closeSession(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let handler = self.resources, handler.key == call.getString("sessionKey"),
               handler.generation == call.getInt("generation") {
                self.invalidate()
            }
            call.resolve()
        }
    }

    @objc func runSecurityProbe(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let test = ReaderResources(book: FileManager.default.temporaryDirectory, generation: self.generation)
            let valid = test.matches(test.key, self.generation) && !test.matches(test.key, self.generation + 1)
            test.invalidate()
            call.resolve(["planC": false, "generationInvalidated": valid && !test.matches(test.key, self.generation)])
        }
    }

    @MainActor public func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                                   decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let allowed = webView === reader && resources?.live == true && action.targetFrame?.isMainFrame == true
            && expected != nil && action.request.url == expected && action.navigationType == .other
        decisionHandler(allowed ? .allow : .cancel)
    }

    @MainActor public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if webView === reader && webView.url == expected { expected = nil; emit("opened") }
    }

    @MainActor public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                                   withError error: Error) {
        if webView === reader { emit("error", code: "resource") }
    }
}
