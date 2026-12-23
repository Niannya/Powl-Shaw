import Capacitor
import Foundation
import UIKit
import WebKit

/// Owned only by the isolated WebView. No handler is installed on the Capacitor origin.
@MainActor
private final class ReaderResources: NSObject, WKURLSchemeHandler {
    let key = UUID().uuidString
    let generation: Int
    let book: URL
    let expires = ProcessInfo.processInfo.systemUptime + 300
    private var revoked = false
    private var transfers: [ObjectIdentifier: Task<Void, Never>] = [:]
    private let types = ["html": "text/html", "htm": "text/html", "xhtml": "text/html",
                         "jpeg": "image/jpeg", "jpg": "image/jpeg", "png": "image/png",
                         "gif": "image/gif", "avif": "image/avif", "webp": "image/webp",
                         "woff2": "font/woff2", "otf": "font/otf", "ttf": "font/ttf"]

    init(book: URL, generation: Int) {
        self.book = book
        self.generation = generation
        super.init()
    }

    var base: String { "psreader://app/res/\(key)/\(generation)/" }
    var live: Bool { !revoked && ProcessInfo.processInfo.systemUptime < expires }
    func matches(_ id: String?, _ gen: Int?) -> Bool { live && key == id && generation == gen }

    func invalidate() {
        revoked = true
        for task in transfers.values { task.cancel() }
        transfers.removeAll()
    }

    func resolve(_ url: URL) -> (URL, String)? {
        guard live, url.absoluteString.hasPrefix(base) else { return nil }
        let path = String(url.absoluteString.dropFirst(base.count))
        guard path.range(of: #"\A[A-Za-z0-9_-][A-Za-z0-9_./-]{0,1023}\z"#, options: .regularExpression) != nil,
              !path.contains(".."), !path.contains("//"), let mime = types[url.pathExtension.lowercased()]
        else { return nil }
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
            "Content-Security-Policy": "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'"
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
        "stageChapter", "openSession", "closeSession", "sendCommand", "runSecurityProbe"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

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

    @MainActor private func invalidate() {
        guard let resources else { return }
        resources.invalidate()
        reader?.navigationDelegate = nil
        reader?.stopLoading()
        reader?.removeFromSuperview()
        reader = nil
        expected = nil
        self.resources = nil
        notifyListeners("sessionClosed", data: ["sessionKey": resources.key, "generation": resources.generation])
    }

    @objc func stageChapter(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.webView?.url?.scheme == "capacitor",
                  self.webView?.url?.host == "localhost",
                  let root = try? NativeStore.partition(call),
                  let book = try? NativeStore.identifier(call.getString("bookId")),
                  let path = call.getString("path"),
                  let html = call.getString("html"),
                  path.range(of: #"\A[A-Za-z0-9_-][A-Za-z0-9_.-]{0,120}\.(?:x?html|htm)\z"#, options: .regularExpression) != nil,
                  !path.contains(".."), html.utf8.count <= 2 * 1024 * 1024 else {
                call.reject("Invalid chapter payload")
                return
            }
            let fm = FileManager.default
            let isLink: (URL) -> Bool = { url in
                (try? url.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) == true
            }
            if isLink(root) { call.reject("Partition symlink rejected"); return }
            let canonicalRoot = root.resolvingSymlinksInPath()
            let booksDir = canonicalRoot.appendingPathComponent("books")
            do {
                if isLink(booksDir) { call.reject("Symlink rejected"); return }
                try fm.createDirectory(at: booksDir, withIntermediateDirectories: true)
                guard booksDir.resolvingSymlinksInPath().path.hasPrefix(canonicalRoot.path + "/") else {
                    call.reject("Path escape rejected"); return
                }
                let dir = booksDir.appendingPathComponent(book)
                if isLink(dir) { call.reject("Symlink rejected"); return }
                try fm.createDirectory(at: dir, withIntermediateDirectories: true)
                let canonicalDir = dir.resolvingSymlinksInPath()
                guard canonicalDir.path.hasPrefix(booksDir.resolvingSymlinksInPath().path + "/") else {
                    call.reject("Path escape rejected"); return
                }
                let target = canonicalDir.appendingPathComponent(path)
                if isLink(target) { call.reject("Symlink rejected"); return }
                guard target.resolvingSymlinksInPath().path.hasPrefix(canonicalDir.path + "/") else {
                    call.reject("Path escape rejected"); return
                }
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
                  let root = try? NativeStore.partition(call),
                  let book = try? NativeStore.identifier(call.getString("bookId")) else {
                call.reject("Invalid reader session")
                return
            }
            self.invalidate()
            self.generation += 1
            self.seq = 0
            self.ack = 0
            self.revision = 0
            let handler = ReaderResources(book: root.appendingPathComponent("books").appendingPathComponent(book),
                                          generation: self.generation)
            self.resources = handler
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            config.defaultWebpagePreferences.allowsContentJavaScript = false
            config.setURLSchemeHandler(handler, forURLScheme: "psreader")
            let view = WKWebView(frame: shell.frame, configuration: config)
            view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.navigationDelegate = self
            view.allowsLinkPreview = false
            self.reader = view
            parent.addSubview(view)
            if let scene = shell.window?.windowScene {
                if self.veil == nil { self.veil = PrivacyVeilManager() }
                self.veil?.attach(to: scene)
            }
            call.resolve(["sessionKey": handler.key, "generation": handler.generation, "plan": "A-prime",
                          "baseUrl": handler.base, "controllerUrl": "", "nonce": UUID().uuidString, "ttlMs": 300000])
            self.emit("ready")
            DispatchQueue.main.asyncAfter(deadline: .now() + 300) { [weak self, weak handler] in
                if let handler, self?.resources === handler { self?.invalidate() }
            }
        }
    }

    @objc func sendCommand(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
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
            if self.resources?.matches(call.getString("sessionKey"), call.getInt("generation")) == true {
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
