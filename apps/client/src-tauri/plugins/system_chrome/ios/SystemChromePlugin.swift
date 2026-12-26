import Foundation
import Security
import Tauri
import UIKit
import WebKit

private struct ChromeState: Decodable {
    let surfaceHex: String
    let isDarkIcons: Bool
    let hideStatusBar: Bool
    let revision: Int64
}
private struct VaultRequest: Decodable {
    let key: String
    let op: String
}
private struct OpenUrlRequest: Decodable {
    let key: String
}
private struct PngRequest: Decodable {
    let filename: String
    let base64Png: String
    let bookKey: String?
    let scopeKey: String?
}
private struct ShareScope: Decodable {
    let bookKey: String?
    let scopeKey: String?

    var isValid: Bool {
        [bookKey, scopeKey].compactMap { $0 }.allSatisfy {
            !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    func matches(_ target: ShareScope) -> Bool {
        (target.bookKey == nil || target.bookKey == bookKey) &&
            (target.scopeKey == nil || target.scopeKey == scopeKey)
    }
}
private struct BackupRequest: Decodable {
    let path: String
}

// The sheet retains this reply through its completion handler, never the other way around.
private final class PngShareReply: NSObject, UIAdaptivePresentationControllerDelegate {
    private var pending: Invoke?
    private weak var sheet: UIActivityViewController?
    private let scope: ShareScope
    private var revoked = false

    init(_ invoke: Invoke, sheet: UIActivityViewController, scope: ShareScope) {
        pending = invoke
        self.sheet = sheet
        self.scope = scope
    }

    func cancel(matching target: ShareScope) {
        guard pending != nil, scope.matches(target) else { return }
        revoked = true
        finish(false)
        dismissIfRevoked()
    }

    func dismissIfRevoked() {
        // UIKit can ignore dismissal during presentation. Retry from its completion.
        guard revoked, let sheet = sheet, !sheet.isBeingPresented, !sheet.isBeingDismissed else { return }
        sheet.dismiss(animated: false)
    }

    func finish(_ done: Bool, error: Error? = nil) {
        guard let invoke = pending else { return }
        pending = nil
        if error != nil {
            invoke.reject("Could not share PNG")
            return
        }
        invoke.resolve(["status": done ? "completed" : "cancelled", "shared": done,
                        "completed": done, "cancelled": !done])
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        finish(false)
    }

    deinit {
        // Programmatic dismissal can drop the handler without either UIKit callback.
        if let invoke = pending {
            DispatchQueue.main.async {
                invoke.resolve(["status": "cancelled", "shared": false,
                                "completed": false, "cancelled": true])
            }
        }
    }
}

final class SystemChromePlugin: Plugin, UIDocumentPickerDelegate {
    private weak var web: WKWebView?
    private var revision: Int64 = -1
    private var keyboard: CGRect = .null
    private var openingUrl = false
    private var pendingBackup: Invoke?
    private weak var activeShare: PngShareReply?

    override func load(webview: WKWebView) {
        web = webview
        webview.scrollView.contentInsetAdjustmentBehavior = .never
        let center = NotificationCenter.default
        for name in [UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardWillHideNotification,
                     UIDevice.orientationDidChangeNotification, UIApplication.didBecomeActiveNotification] {
            center.addObserver(self, selector: #selector(refresh(_:)), name: name, object: nil)
        }
    }

    @objc private func refresh(_ notification: Notification) {
        if let screen = notification.object as? UIScreen, let window = web?.window,
           screen !== window.screen { return }
        if notification.name == UIResponder.keyboardWillHideNotification {
            keyboard = .null
        } else if let rect = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect {
            keyboard = rect
        }
        DispatchQueue.main.async { self.publish() }
    }

    private func publish() {
        guard let web = web, let window = web.window else { return }
        let safe = window.safeAreaInsets
        var overlap: CGFloat = 0
        if !keyboard.isNull {
            let frame = window.convert(keyboard, from: window.screen.coordinateSpace)
            let covered = window.bounds.intersection(frame)
            if !covered.isEmpty && frame.maxY >= window.bounds.maxY {
                overlap = web.bounds.intersection(web.convert(covered, from: window)).height
            }
        }
        let values = [safe.top, safe.right, safe.bottom, safe.left, overlap]
        web.evaluateJavaScript("""
        ['native-safe-top','native-safe-right','native-safe-bottom','native-safe-left','ime-bottom']
          .forEach((key,i)=>document.documentElement?.style.setProperty('--ps-'+key,\(values)[i]+'px'))
        """, completionHandler: nil)
    }

    @objc func chrome(_ invoke: Invoke) throws {
        let state = try invoke.parseArgs(ChromeState.self)
        guard let rgb = UInt32(state.surfaceHex.dropFirst(), radix: 16) else {
            invoke.reject("Invalid color")
            return
        }
        DispatchQueue.main.async {
            if state.revision >= self.revision {
                self.revision = state.revision
                let color = UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                                    blue: CGFloat(rgb & 255) / 255, alpha: 1)
                UIView.performWithoutAnimation {
                    self.web?.isOpaque = false
                    self.web?.backgroundColor = color
                    self.web?.scrollView.backgroundColor = color
                    self.web?.window?.backgroundColor = color
                    UIApplication.shared.setStatusBarStyle(state.isDarkIcons ? .darkContent : .lightContent, animated: false)
                    UIApplication.shared.setStatusBarHidden(state.hideStatusBar, with: .none)
                }
                self.publish()
            }
            invoke.resolve()
        }
    }

    @objc func openUrl(_ invoke: Invoke) throws {
        let raw = try invoke.parseArgs(OpenUrlRequest.self).key
        // Match native::open_external_url before Foundation can percent-encode invalid input.
        let forbidden = CharacterSet.whitespacesAndNewlines.union(.controlCharacters)
            .union(CharacterSet(charactersIn: "\"'<>"))
        guard raw.hasPrefix("https://powlshaw.com/") ||
                raw.hasPrefix("https://github.com/Tzimtzum414/PowlShaw/") ||
                raw.hasPrefix("https://accounts.google.com/o/oauth2/"),
              raw.rangeOfCharacter(from: forbidden) == nil,
              let url = URL(string: raw), url.scheme == "https" else {
            invoke.reject("Unsupported update URL")
            return
        }
        DispatchQueue.main.async {
            guard !self.openingUrl, UIApplication.shared.applicationState == .active else {
                invoke.reject("Cannot open update URL now")
                return
            }
            self.openingUrl = true
            UIApplication.shared.open(url, options: [:]) { opened in
                self.openingUrl = false
                if opened {
                    invoke.resolve()
                } else {
                    invoke.reject("Could not open update URL")
                }
            }
        }
    }

    @objc func lookup(_ invoke: Invoke) throws {
        let term = try invoke.parseArgs(VaultRequest.self).key
        DispatchQueue.main.async { [weak self] in
            guard let root = self?.web?.window?.rootViewController,
                  root.presentedViewController == nil,
                  UIReferenceLibraryViewController.dictionaryHasDefinition(forTerm: term) else {
                invoke.resolve(["opened": false])
                return
            }
            root.present(UIReferenceLibraryViewController(term: term), animated: true)
            invoke.resolve(["opened": true])
        }
    }

    private func readPng(_ invoke: Invoke) throws -> (UIImage, ShareScope)? {
        let request = try invoke.parseArgs(PngRequest.self)
        let scope = ShareScope(bookKey: request.bookKey, scopeKey: request.scopeKey)
        guard scope.isValid, request.filename.hasSuffix(".png"), request.base64Png.utf8.count <= 22_369_624,
              let data = Data(base64Encoded: request.base64Png), data.count <= 16_777_216,
              data.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
              let image = UIImage(data: data) else {
            invoke.reject("Invalid PNG")
            return nil
        }
        return (image, scope)
    }

    @objc func copyPng(_ invoke: Invoke) throws {
        guard let (image, _) = try readPng(invoke) else { return }
        DispatchQueue.main.async {
            UIPasteboard.general.image = image
            invoke.resolve(["copied": true])
        }
    }

    @objc func sharePng(_ invoke: Invoke) throws {
        guard let (image, scope) = try readPng(invoke) else { return }
        DispatchQueue.main.async { [weak self] in
            guard UIApplication.shared.applicationState == .active,
                  let presenter = self?.web?.window?.rootViewController,
                  !presenter.isBeingDismissed, presenter.presentedViewController == nil,
                  let source = presenter.viewIfLoaded, source.window != nil else {
                invoke.reject("Share sheet unavailable")
                return
            }
            let sheet = UIActivityViewController(activityItems: [image], applicationActivities: nil)
            if let popover = sheet.popoverPresentationController {
                popover.sourceView = source
                popover.sourceRect = CGRect(x: source.bounds.midX, y: source.bounds.midY, width: 1, height: 1)
                popover.permittedArrowDirections = []
            }
            let reply = PngShareReply(invoke, sheet: sheet, scope: scope)
            self?.activeShare = reply
            sheet.presentationController?.delegate = reply
            sheet.completionWithItemsHandler = { _, done, _, error in
                // Serialize activity completion with the presentation delegate's dismissal.
                DispatchQueue.main.async { reply.finish(done, error: error) }
            }
            presenter.present(sheet, animated: true) { reply.dismissIfRevoked() }
        }
    }

    @objc func clearShareCache(_ invoke: Invoke) throws {
        let target = try invoke.parseArgs(ShareScope.self)
        guard target.isValid else {
            invoke.reject("Invalid share scope")
            return
        }
        DispatchQueue.main.async { [weak self] in
            // PNGs go straight to UIKit in memory. Only the pending sheet is ours to
            // retract. Never remove pasteboard contents, saved photos or other files.
            self?.activeShare?.cancel(matching: target)
            invoke.resolve(["cleared": true])
        }
    }

    @objc func root(_ invoke: Invoke) throws {
        var url = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                              appropriateFor: nil, create: true)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try url.setResourceValues(flags)
        invoke.resolve(["path": url.path])
    }

    // Export the complete staged file. The generic save dialog exports an
    // empty placeholder and requires writing through the returned URL.
    @objc func exportBackup(_ invoke: Invoke) throws {
        let request = try invoke.parseArgs(BackupRequest.self)
        let source = URL(fileURLWithPath: request.path).resolvingSymlinksInPath()
        let directory = source.deletingLastPathComponent()
        let storage = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                  appropriateFor: nil, create: false)
        guard directory.deletingLastPathComponent().path == storage.resolvingSymlinksInPath().path,
              directory.lastPathComponent.hasPrefix(".backup-"), ["psv3", "md"].contains(source.pathExtension),
              FileManager.default.isReadableFile(atPath: source.path) else {
            invoke.reject("Backup unavailable")
            return
        }
        DispatchQueue.main.async {
            guard self.pendingBackup == nil, let presenter = self.web?.window?.rootViewController,
                  presenter.presentedViewController == nil else {
                invoke.reject("Backup picker unavailable")
                return
            }
            let picker: UIDocumentPickerViewController
            if #available(iOS 14.0, *) {
                picker = UIDocumentPickerViewController(forExporting: [source], asCopy: true)
            } else {
                picker = UIDocumentPickerViewController(url: source, in: .exportToService)
            }
            self.pendingBackup = invoke
            picker.delegate = self
            picker.modalPresentationStyle = .fullScreen
            presenter.present(picker, animated: true)
        }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        defer { pendingBackup = nil }
        guard !urls.isEmpty else {
            pendingBackup?.reject("Backup export failed")
            return
        }
        pendingBackup?.resolve()
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        pendingBackup?.reject("Backup export cancelled")
        pendingBackup = nil
    }

    @objc func vault(_ invoke: Invoke) throws {
        let request = try invoke.parseArgs(VaultRequest.self)
        guard request.op == "legacy", request.key.hasPrefix("device_token_") ||
            request.key.hasPrefix("byos_refresh_") else {
            invoke.reject("Unsupported key")
            return
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: "capacitor-storage_" + request.key,
            kSecAttrSynchronizable as String: kSecAttrSynchronizableAny,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound {
            invoke.resolve()
        } else if status == errSecSuccess, let data = result as? Data,
                  let value = String(data: data, encoding: .utf8) {
            invoke.resolve(["value": value])
        } else {
            invoke.reject("Keychain unavailable")
        }
    }
}

@_cdecl("init_plugin_system_chrome")
public func initSystemChrome() -> Plugin { SystemChromePlugin() }
