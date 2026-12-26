import UIKit

@MainActor
final class PrivacyVeilManager: NSObject {
    static let shared = PrivacyVeilManager()
    private weak var scene: UIWindowScene?
    private var curtain: UIWindow?
    private let prefs = UserDefaults.standard
    var enabled: Bool { prefs.bool(forKey: "privacyVeil") }

    func configure(enabled: Bool, paper: Int, dark: Bool) {
        prefs.set(enabled, forKey: "privacyVeil")
        prefs.set(paper, forKey: "veilPaper")
        prefs.set(dark, forKey: "veilDark")
        uncover()
        if let scene, scene.activationState != .foregroundActive { sceneWillResignActive(scene) }
    }

    // The reader host also calls attach. Keep only the scene delegate's window.
    func attach(to scene: UIWindowScene) {
        guard self === Self.shared else { Self.shared.attach(to: scene); return }
        guard self.scene !== scene else { return }
        detach()
        self.scene = scene
        if scene.activationState != .foregroundActive { sceneWillResignActive(scene) }
    }

    func detach() {
        uncover()
        scene = nil
    }

    func sceneWillResignActive(_ scene: UIWindowScene) {
        guard enabled, scene === self.scene, curtain == nil else { return }
        let window = UIWindow(windowScene: scene)
        window.windowLevel = .alert + 1
        let controller = UIViewController()
        let rgb = prefs.integer(forKey: "veilPaper")
        controller.view.backgroundColor = UIColor(red: CGFloat((rgb >> 16) & 255) / 255,
            green: CGFloat((rgb >> 8) & 255) / 255, blue: CGFloat(rgb & 255) / 255, alpha: 1)
        window.overrideUserInterfaceStyle = prefs.bool(forKey: "veilDark") ? .dark : .light
        // SplashMark is the bundled moon BrandMark, with light and dark variants.
        let mark = UIImageView(image: UIImage(named: "SplashMark"))
        mark.contentMode = .scaleAspectFit
        mark.translatesAutoresizingMaskIntoConstraints = false
        controller.view.addSubview(mark)
        NSLayoutConstraint.activate([
            mark.centerXAnchor.constraint(equalTo: controller.view.centerXAnchor),
            mark.centerYAnchor.constraint(equalTo: controller.view.centerYAnchor),
            mark.widthAnchor.constraint(equalToConstant: 144),
            mark.heightAnchor.constraint(equalTo: mark.widthAnchor)
        ])
        window.rootViewController = controller
        window.isHidden = false
        window.layoutIfNeeded()
        curtain = window
    }

    func uncover() {
        curtain?.isHidden = true
        curtain = nil
    }
}
