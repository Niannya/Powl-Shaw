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

final class SystemChromePlugin: Plugin {
    private weak var web: WKWebView?
    private var revision: Int64 = -1
    private var keyboard: CGRect = .null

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
        if let rect = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect {
            keyboard = rect
        }
        DispatchQueue.main.async { self.publish() }
    }

    private func publish() {
        guard let web = web, let window = web.window else { return }
        let safe = window.safeAreaInsets
        let overlap = keyboard.isNull ? 0 : web.bounds.intersection(web.convert(keyboard, from: nil)).height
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

    @objc func root(_ invoke: Invoke) throws {
        var url = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                              appropriateFor: nil, create: true)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try url.setResourceValues(flags)
        invoke.resolve(["path": url.path])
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