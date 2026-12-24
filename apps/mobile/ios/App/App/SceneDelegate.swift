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

private final class PowlShawViewController: CAPBridgeViewController {
    let inbound = PowlShawInboundImportPlugin()
    let device = PowlShawDeviceBridgePlugin()

    override func instanceDescriptor() -> InstanceDescriptor {
        let descriptor = super.instanceDescriptor()
        descriptor.serverURL = nil
        return descriptor
    }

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
        bridge?.registerPluginInstance(inbound)
        bridge?.registerPluginInstance(device)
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
    private let shell = PowlShawViewController()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        let newWindow = UIWindow(windowScene: windowScene)
        newWindow.rootViewController = shell
        newWindow.makeKeyAndVisible()
        window = newWindow

        PrivacyVeilManager.shared.attach(to: windowScene)
        if let shortcut = connectionOptions.shortcutItem { _ = shell.device.open(shortcut) }
        if !connectionOptions.urlContexts.isEmpty {
            self.scene(scene, openURLContexts: connectionOptions.urlContexts)
        } else {
            SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        }
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        if contexts.contains(where: { $0.url.isFileURL }) {
            shell.inbound.receive(contexts.map { $0.url })
        } else {
            SceneDelegateProxy.shared.scene(scene, openURLContexts: contexts)
        }
    }

    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        completionHandler(shell.device.open(shortcutItem))
    }

    func sceneWillResignActive(_ scene: UIScene) {
        if let scene = scene as? UIWindowScene { PrivacyVeilManager.shared.sceneWillResignActive(scene) }
    }

    func sceneDidBecomeActive(_ scene: UIScene) { PrivacyVeilManager.shared.uncover() }

    func sceneDidDisconnect(_ scene: UIScene) { PrivacyVeilManager.shared.detach() }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
