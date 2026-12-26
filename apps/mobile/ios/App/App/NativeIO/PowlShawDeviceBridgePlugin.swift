import Capacitor
import UIKit
import WebKit

@MainActor
private final class CommunityController: UIViewController, WKNavigationDelegate {
    private let browser: WKWebView
    private let onClose: (URL?) -> Void
    private var closing = false

    static func allowed(_ url: URL) -> Bool {
        guard url.scheme == "https", url.host == "powlshaw.com",
              url.user == nil, url.password == nil, url.port == nil else { return false }
        return url.absoluteString.range(of: #"\Ahttps://powlshaw\.com(?:[/?#]|\z)"#,
                                        options: .regularExpression) != nil
    }

    init(url: URL, agent: String?, rules: WKContentRuleList, onClose: @escaping (URL?) -> Void) {
        let config = WKWebViewConfiguration()
        config.userContentController.add(rules)
        config.applicationNameForUserAgent = "PowlShawCommunity/2"
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        browser = WKWebView(frame: .zero, configuration: config)
        self.onClose = onClose
        super.init(nibName: nil, bundle: nil)
        if let agent, agent.range(of: #"\A[ -~]{1,512}\z"#, options: .regularExpression) != nil {
            browser.customUserAgent = agent + " PowlShawCommunity/2"
        }
        browser.navigationDelegate = self
        browser.allowsLinkPreview = false
        navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .close, target: self,
                                                           action: #selector(closeTapped))
        browser.load(URLRequest(url: url))
    }

    required init?(coder: NSCoder) { fatalError("Use init(url:agent:rules:onClose:)") }
    override func loadView() { view = browser }

    @objc private func closeTapped() { close() }

    func close(_ link: URL? = nil) {
        guard !closing else { return }
        closing = true
        browser.navigationDelegate = nil
        browser.stopLoading()
        dismiss(animated: true) { [onClose] in onClose(link) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if url.absoluteString.hasPrefix("powlshaw://"), action.targetFrame?.isMainFrame != false {
            decisionHandler(.cancel)
            close(url)
            return
        }
        decisionHandler(Self.allowed(url) && action.targetFrame != nil ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard let url = response.response.url, Self.allowed(url) else { decisionHandler(.cancel); return }
        decisionHandler(.allow)
    }
}

@objc(PowlShawDeviceBridgePlugin)
public final class PowlShawDeviceBridgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PowlShawDeviceBridgePlugin"
    public let jsName = "PowlShawDeviceBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        "openCommunityView", "closeCommunityView", "exportFile",
        "mobileApiRequest", "lookupTerm", "setPrivacyVeil", "setSystemChrome", "updateDynamicShortcuts", "setBackState"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    @MainActor private var books: [(id: String, title: String)]?

    @MainActor private var community: CommunityController?

    @objc func openCommunityView(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let raw = call.getString("url"), !raw.contains("\\"),
                  let url = URL(string: raw), CommunityController.allowed(url)
            else { call.reject("Invalid community URL"); return }
            // Apply the same origin boundary to subresources. Custom scheme navigation
            // is cancelled by the delegate and delivered only to the app shell.
            let rules = #"""
            [
              {"trigger":{"url-filter":"^https?://"},"action":{"type":"block"}},
              {"trigger":{"url-filter":"^https://powlshaw\\.com/"},"action":{"type":"ignore-previous-rules"}}
            ]
            """#
            WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "CommunityOrigin",
                encodedContentRuleList: rules) { list, _ in
                DispatchQueue.main.async {
                    guard let list, let host = self.bridge?.viewController,
                          host.presentedViewController == nil, self.community == nil
                    else { call.reject("Community unavailable"); return }
                    let page = CommunityController(url: url, agent: call.getString("userAgent"), rules: list) {
                        [weak self] link in
                        self?.community = nil
                        if let link { self?.notifyListeners("communityDeepLink", data: ["url": link.absoluteString]) }
                        self?.notifyListeners("communityClosed", data: [:])
                    }
                    self.community = page
                    let modal = UINavigationController(rootViewController: page)
                    modal.modalPresentationStyle = .fullScreen
                    host.present(modal, animated: true) { call.resolve() }
                }
            }
        }
    }

    @objc func closeCommunityView(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.community?.close()
            call.resolve()
        }
    }

    @objc func exportFile(_ call: CAPPluginCall) {
        guard let name = call.getString("filename"), let mime = call.getString("mimeType"),
              mime.range(of: #"\A[A-Za-z0-9.+_-]+/[A-Za-z0-9.+_-]+\z"#, options: .regularExpression) != nil,
              let encoded = call.getString("base64"), let data = Data(base64Encoded: encoded)
        else { call.reject("Invalid export"); return }
        let filename = name.replacingOccurrences(of: #"[\\/:*?"<>|\p{Cc}]"#, with: "_", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"^\.*"#, with: "", options: .regularExpression)
        guard !filename.isEmpty, filename.utf8.count <= 255 else { call.reject("Invalid filename"); return }
        let fm = FileManager.default
        let directory = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let file = directory.appendingPathComponent(filename)
        do {
            try fm.createDirectory(at: directory, withIntermediateDirectories: false)
            try data.write(to: file, options: .atomic)
        } catch {
            try? fm.removeItem(at: directory)
            call.reject("Export failed")
            return
        }
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController, host.presentedViewController == nil,
                  host.view.window != nil else {
                try? fm.removeItem(at: directory)
                call.reject("Share sheet unavailable")
                return
            }
            let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            sheet.title = call.getString("title")
            sheet.popoverPresentationController?.sourceView = host.view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: host.view.bounds.midX,
                                                                      y: host.view.bounds.midY, width: 1, height: 1)
            sheet.completionWithItemsHandler = { _, completed, _, error in
                try? fm.removeItem(at: directory)
                if error != nil { call.reject("Export failed"); return }
                call.resolve(["status": completed ? "saved" : "cancelled"])
            }
            host.present(sheet, animated: true)
        }
    }

    // Predictive back is Android-only. Accept the same snapshots on both platforms.
    @objc func setBackState(_ call: CAPPluginCall) { call.resolve() }

    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest,
                        completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    @objc func mobileApiRequest(_ call: CAPPluginCall) {
        let prefix = "https://powlshaw.com/api/mobile/"
        let body = call.getString("body")
        let auth = call.getString("authorization")
        guard let raw = call.getString("url"), raw.hasPrefix(prefix),
              !raw.contains("\\"), !raw.contains(".."),
              String(raw.dropFirst(prefix.count)).range(
                of: #"^[A-Za-z0-9_/-]+(?:\?[A-Za-z0-9_=&-]+)?\z"#,
                options: .regularExpression) != nil,
              let url = URL(string: raw), url.scheme == "https", url.host == "powlshaw.com",
              url.user == nil, url.password == nil, url.port == nil,
              let method = call.getString("method"), method == "GET" || method == "POST",
              body == nil || method == "POST",
              auth == nil || auth?.range(of: #"^Bearer [A-Za-z0-9_-]+\z"#, options: .regularExpression) != nil
        else { call.reject("Invalid mobile request"); return }

        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 15
        config.timeoutIntervalForResource = 15
        let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpShouldHandleCookies = false
        if let auth { request.setValue(auth, forHTTPHeaderField: "Authorization") }
        if let body {
            request.httpBody = Data(body.utf8)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        session.dataTask(with: request) { data, response, error in
            guard error == nil, let http = response as? HTTPURLResponse else {
                call.reject("Mobile request failed")
                return
            }
            call.resolve(["status": http.statusCode,
                          "body": String(decoding: data ?? Data(), as: UTF8.self),
                          "contentType": http.value(forHTTPHeaderField: "Content-Type") ?? ""])
        }.resume()
        session.finishTasksAndInvalidate()
    }

    @objc func lookupTerm(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let term = call.getString("term")?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !term.isEmpty, term.utf16.count <= 256, let host = self.bridge?.viewController,
                  host.presentedViewController == nil else { call.reject("Dictionary unavailable"); return }
            host.present(UIReferenceLibraryViewController(term: term), animated: true) { call.resolve() }
        }
    }

    @objc func setPrivacyVeil(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let hex = call.getString("paperBgHex"), hex.count == 7, hex.first == "#",
                  let rgb = Int(hex.dropFirst(), radix: 16), let enabled = call.getBool("enabled")
            else { call.reject("Invalid veil settings"); return }
            PrivacyVeilManager.shared.configure(enabled: enabled, paper: rgb, dark: call.getBool("isDark", false))
            self.publish(redact: enabled)
            call.resolve()
        }
    }

    @objc func setSystemChrome(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let hex = call.getString("backgroundColor"), hex.count == 7, hex.first == "#",
                  let rgb = Int(hex.dropFirst(), radix: 16)
            else { call.reject("Invalid chrome color"); return }
            let color = UIColor(
                red: CGFloat((rgb >> 16) & 0xff) / 255,
                green: CGFloat((rgb >> 8) & 0xff) / 255,
                blue: CGFloat(rgb & 0xff) / 255,
                alpha: 1
            )
            self.webView?.backgroundColor = color
            self.bridge?.viewController?.view.backgroundColor = color
            call.resolve()
        }
    }

    @objc func updateDynamicShortcuts(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            do {
                self.books = try call.getArray("books", []).prefix(4).map { value in
                    guard let book = value as? JSObject else { throw NativeStore.Failure.invalidInput }
                    return (try NativeStore.identifier(book["bookId"] as? String), book["title"] as? String ?? "")
                }
                self.publish(redact: PrivacyVeilManager.shared.enabled || call.getBool("privacyVeilEnabled", false))
                call.resolve()
            } catch { call.reject("Invalid shortcuts") }
        }
    }

    @MainActor private func publish(redact: Bool) {
        let app = UIApplication.shared
        guard let books else {
            if redact {
                app.shortcutItems = (app.shortcutItems ?? []).prefix(4).map {
                    UIApplicationShortcutItem(type: $0.type, localizedTitle: "继续阅读",
                                              localizedSubtitle: nil, icon: nil, userInfo: $0.userInfo)
                }
            }
            return
        }
        app.shortcutItems = books.map { book in
            let label = redact || book.title.isEmpty ? "继续阅读" : "继续阅读《\(book.title)》"
            return UIApplicationShortcutItem(type: "book." + book.id, localizedTitle: label,
                localizedSubtitle: nil, icon: UIApplicationShortcutIcon(systemImageName: "book"), userInfo: nil)
        }
    }

    func open(_ item: UIApplicationShortcutItem) -> Bool {
        guard item.type.hasPrefix("book."),
              let id = try? NativeStore.identifier(String(item.type.dropFirst(5))) else { return false }
        notifyListeners("openBook", data: ["bookId": id], retainUntilConsumed: true)
        return true
    }
}
