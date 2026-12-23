import UIKit
import UniformTypeIdentifiers
import WebKit
import Capacitor

@objc(PowlShawClipboardPlugin)
public final class PowlShawClipboardPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PowlShawClipboardPlugin"
    public let jsName = "PowlShawClipboard"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "copyImage", returnType: CAPPluginReturnPromise)
    ]

    @objc func copyImage(_ call: CAPPluginCall) {
        guard let rawBase64 = call.getString("base64")?.trimmingCharacters(in: .whitespacesAndNewlines),
              !rawBase64.isEmpty,
              let data = Data(base64Encoded: rawBase64, options: .ignoreUnknownCharacters) else {
            call.reject("Missing or invalid base64 image data")
            return
        }

        let pngMagic: [UInt8] = [0x89, 0x50, 0x4E, 0x47]
        guard data.count >= 8,
              Array(data.prefix(4)) == pngMagic,
              UIImage(data: data) != nil else {
            call.reject("Payload is not a valid PNG image")
            return
        }

        DispatchQueue.main.async {
            UIPasteboard.general.setData(data, forPasteboardType: UTType.png.identifier)
            call.resolve(["copied": true])
        }
    }
}

private final class PowlShawNavigationProxy: NSObject, WKNavigationDelegate {
    private static let customHostKey = "powlshaw_custom_mirror_host"
    private static let paramSaveHost = "ps_save_host"
    private static let paramResetHost = "ps_reset_host"

    private weak var underlying: WKNavigationDelegate?
    private weak var bridge: CAPBridgeProtocol?

    init(underlying: WKNavigationDelegate?, bridge: CAPBridgeProtocol?) {
        self.underlying = underlying
        self.bridge = bridge
        super.init()
    }

    override func responds(to aSelector: Selector!) -> Bool {
        if super.responds(to: aSelector) {
            return true
        }
        return underlying?.responds(to: aSelector) ?? false
    }

    override func forwardingTarget(for aSelector: Selector!) -> Any? {
        if let underlying = underlying, underlying.responds(to: aSelector) {
            return underlying
        }
        return super.forwardingTarget(for: aSelector)
    }

    private func stripHostControlParams(from url: URL) -> URL {
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let items = components.queryItems,
              !items.isEmpty else {
            return url
        }
        let filtered = items.filter {
            $0.name != Self.paramSaveHost && $0.name != Self.paramResetHost
        }
        components.queryItems = filtered.isEmpty ? nil : filtered
        return components.url ?? url
    }

    private func isOfflineErrorURL(_ url: URL?) -> Bool {
        guard let url = url, let errorURL = bridge?.config.errorPathURL else {
            return false
        }
        return url.scheme?.lowercased() == errorURL.scheme?.lowercased() &&
            url.host?.lowercased() == errorURL.host?.lowercased() &&
            url.path == errorURL.path
    }

    private func loadOfflineFallback(on webView: WKWebView, reason: String, code: String, from failedURL: String?) {
        guard let errorURL = bridge?.config.errorPathURL else {
            return
        }
        var components = URLComponents(url: errorURL, resolvingAgainstBaseURL: false)
        var items = [
            URLQueryItem(name: "reason", value: reason),
            URLQueryItem(name: "code", value: code)
        ]
        if let failedURL = failedURL, !failedURL.isEmpty {
            items.append(URLQueryItem(name: "from", value: failedURL))
        }
        components?.queryItems = items
        if let target = components?.url ?? bridge?.config.errorPathURL {
            webView.load(URLRequest(url: target))
        }
    }

    private func isBenignCancellation(_ error: Error) -> Bool {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
            return true
        }
        // WebKit emits "Frame load interrupted" (102) when policy cancels a load for external open / clean redirect.
        if nsError.domain == "WebKitErrorDomain" && nsError.code == 102 {
            return true
        }
        return false
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        underlying?.webView?(webView, didStartProvisionalNavigation: navigation)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        underlying?.webView?(webView, didCommit: navigation)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        underlying?.webView?(webView, didFinish: navigation)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if let target = navigationAction.request.url {
            let scheme = target.scheme?.lowercased()
            let host = target.host?.lowercased()
            let isHttp = scheme == "https" || scheme == "http"
            let localScheme = bridge?.config.localURL.scheme?.lowercased() ?? "capacitor"
            let localHost = bridge?.config.localURL.host?.lowercased() ?? "localhost"
            let defaultHost = bridge?.config.serverURL.host?.lowercased()
            let currentURL = webView.url
            let fromLocalShell = currentURL?.scheme?.lowercased() == localScheme &&
                currentURL?.host?.lowercased() == localHost
            let isMainFrame = navigationAction.targetFrame == nil ||
                navigationAction.targetFrame?.isMainFrame == true
            let queryItems = URLComponents(url: target, resolvingAgainstBaseURL: false)?.queryItems ?? []
            let wantsSave = queryItems.contains { $0.name == Self.paramSaveHost && $0.value == "1" }
            let wantsReset = queryItems.contains { $0.name == Self.paramResetHost && $0.value == "1" }

            // Always allow bundled local shell resources in-app.
            if scheme == localScheme && host == localHost {
                if wantsReset {
                    UserDefaults.standard.removeObject(forKey: Self.customHostKey)
                }
                decisionHandler(.allow)
                return
            }

            // Only save/clear custom mirror host when offline.html explicitly signals it,
            // preventing external links (e.g. GitHub Releases) from overwriting the saved host.
            if fromLocalShell && isMainFrame && isHttp, let host = host {
                let isDefaultHost = defaultHost != nil && defaultHost == host
                if wantsReset || isDefaultHost {
                    UserDefaults.standard.removeObject(forKey: Self.customHostKey)
                } else if wantsSave {
                    UserDefaults.standard.set(host, forKey: Self.customHostKey)
                }

                if wantsSave || wantsReset {
                    let cleanTarget = stripHostControlParams(from: target)
                    decisionHandler(.cancel)
                    webView.load(URLRequest(url: cleanTarget))
                    return
                }
            }

            if isHttp,
               let host = host,
               let savedHost = UserDefaults.standard.string(forKey: Self.customHostKey)?.lowercased(),
               savedHost == host {
                decisionHandler(.allow)
                return
            }
        }

        if let underlying = underlying,
           underlying.responds(to: NSSelectorFromString("webView:decidePolicyForNavigationAction:decisionHandler:")) {
            underlying.webView?(webView, decidePolicyFor: navigationAction, decisionHandler: decisionHandler)
            return
        }
        decisionHandler(.allow)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        if navigationResponse.isForMainFrame,
           let httpResponse = navigationResponse.response as? HTTPURLResponse,
           502...504 ~= httpResponse.statusCode {
            let failedURL = httpResponse.url?.absoluteString
            decisionHandler(.cancel)
            loadOfflineFallback(
                on: webView,
                reason: "http",
                code: String(httpResponse.statusCode),
                from: failedURL
            )
            return
        }

        if let underlying = underlying,
           underlying.responds(to: NSSelectorFromString("webView:decidePolicyForNavigationResponse:decisionHandler:")) {
            underlying.webView?(webView, decidePolicyFor: navigationResponse, decisionHandler: decisionHandler)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if isBenignCancellation(error) {
            return
        }
        let nsError = error as NSError
        let failingURLString = nsError.userInfo[NSURLErrorFailingURLStringErrorKey] as? String
        let failingURL = failingURLString.flatMap { URL(string: $0) }
        if !isOfflineErrorURL(failingURL), bridge?.config.errorPathURL != nil {
            loadOfflineFallback(
                on: webView,
                reason: "net",
                code: String(nsError.code),
                from: failingURLString
            )
            return
        }
        underlying?.webView?(webView, didFail: navigation, withError: error)
    }

    func webView(
        _ webView: WKWebView,
        didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: Error
    ) {
        // Ignore -999 (NSURLErrorCancelled) and frame-load interruptions so rapid taps/redirects
        // do not kick users out to offline.html.
        if isBenignCancellation(error) {
            return
        }
        let nsError = error as NSError
        let failingURLString = nsError.userInfo[NSURLErrorFailingURLStringErrorKey] as? String
        let failingURL = failingURLString.flatMap { URL(string: $0) }
        if !isOfflineErrorURL(failingURL), bridge?.config.errorPathURL != nil {
            loadOfflineFallback(
                on: webView,
                reason: "net",
                code: String(nsError.code),
                from: failingURLString
            )
            return
        }
        underlying?.webView?(webView, didFailProvisionalNavigation: navigation, withError: error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        underlying?.webViewWebContentProcessDidTerminate?(webView)
    }
}

private final class PowlShawViewController: CAPBridgeViewController {
    private var navProxy: PowlShawNavigationProxy?

    private static let dynamicBackground = UIColor { traitCollection in
        if traitCollection.userInterfaceStyle == .dark {
            return UIColor(red: 22.0 / 255.0, green: 20.0 / 255.0, blue: 18.0 / 255.0, alpha: 1.0)
        }
        return UIColor(red: 247.0 / 255.0, green: 246.0 / 255.0, blue: 243.0 / 255.0, alpha: 1.0)
    }

    private func applyBackgroundAppearance() {
        let resolved = Self.dynamicBackground.resolvedColor(with: traitCollection)
        view.backgroundColor = resolved
        webView?.backgroundColor = resolved
        webView?.scrollView.backgroundColor = resolved
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(PowlShawClipboardPlugin())
        bridge?.registerPluginInstance(PowlShawSqlitePlugin())
        bridge?.registerPluginInstance(PowlShawReaderHostPlugin())
        guard let webView = webView else { return }
        let proxy = PowlShawNavigationProxy(underlying: webView.navigationDelegate, bridge: bridge)
        navProxy = proxy
        webView.navigationDelegate = proxy
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        webView?.isOpaque = false
        webView?.allowsBackForwardNavigationGestures = true
        webView?.scrollView.contentInsetAdjustmentBehavior = .never
        applyBackgroundAppearance()

        if #available(iOS 17.0, *) {
            registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (controller: PowlShawViewController, _) in
                controller.applyBackgroundAppearance()
            }
        }
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        let newWindow = UIWindow(windowScene: windowScene)
        newWindow.rootViewController = PowlShawViewController()
        newWindow.makeKeyAndVisible()
        window = newWindow

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
