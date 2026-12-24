import Capacitor
import UIKit

@objc(PowlShawDeviceBridgePlugin)
public final class PowlShawDeviceBridgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PowlShawDeviceBridgePlugin"
    public let jsName = "PowlShawDeviceBridge"
    public let pluginMethods = [
        "lookupTerm", "setPrivacyVeil", "updateDynamicShortcuts", "setBackState"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    @MainActor private var books: [(id: String, title: String)]?

    // Predictive back is Android-only. Accept the same snapshots on both platforms.
    @objc func setBackState(_ call: CAPPluginCall) { call.resolve() }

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
