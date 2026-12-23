import UIKit

/// One manager per reader scene. UIKit posts willDeactivate synchronously
/// before taking a snapshot, including when the reader is not on screen.
@MainActor
final class PrivacyVeilManager: NSObject {
    private weak var scene: UIWindowScene?
    private var curtain: UIWindow?
    private var shortcuts: [UIApplicationShortcutItem]?
    private var redacted: [UIApplicationShortcutItem] = []

    func attach(to scene: UIWindowScene) {
        guard self.scene !== scene else { return }
        detach()
        self.scene = scene
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(resign(_:)), name: UIScene.willDeactivateNotification, object: scene)
        center.addObserver(self, selector: #selector(activate(_:)), name: UIScene.didActivateNotification, object: scene)
        if scene.activationState != .foregroundActive { sceneWillResignActive(scene) }
    }

    func detach() {
        NotificationCenter.default.removeObserver(self)
        uncover()
        scene = nil
    }

    @objc private func resign(_ note: Notification) {
        if let scene = note.object as? UIWindowScene { sceneWillResignActive(scene) }
    }

    @objc private func activate(_ note: Notification) { uncover() }

    func sceneWillResignActive(_ scene: UIWindowScene) {
        guard scene === self.scene, curtain == nil else { return }
        let window = UIWindow(windowScene: scene)
        window.windowLevel = .alert + 1
        let controller = UIViewController()
        controller.view.backgroundColor = .systemBackground
        window.rootViewController = controller
        window.isHidden = false
        curtain = window

        let app = UIApplication.shared
        shortcuts = app.shortcutItems
        redacted = (shortcuts ?? []).map {
            UIApplicationShortcutItem(type: $0.type, localizedTitle: "打开破晓",
                                      localizedSubtitle: nil, icon: nil, userInfo: $0.userInfo)
        }
        app.shortcutItems = redacted
    }

    private func uncover() {
        curtain?.isHidden = true
        curtain = nil
        let app = UIApplication.shared
        if let saved = shortcuts, app.shortcutItems == redacted {
            app.shortcutItems = saved
        }
        shortcuts = nil
        redacted = []
    }
}
