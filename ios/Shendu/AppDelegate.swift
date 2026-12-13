import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let privacyScreen = UIView()
    private var showSettings = false

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = BrowserController()
        window.tintColor = Palette.teal
        self.window = window
        showSettings = connectionOptions.shortcutItem != nil
        window.makeKeyAndVisible()
    }

    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        guard let browser = window?.rootViewController as? BrowserController else {
            completionHandler(false)
            return
        }
        browser.presentSettings()
        completionHandler(true)
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        privacyScreen.removeFromSuperview()
        if showSettings {
            showSettings = false
            (window?.rootViewController as? BrowserController)?.presentSettings()
        }
    }

    // Do not leave a journal or an account balance visible in the app switcher.
    func sceneWillResignActive(_ scene: UIScene) {
        guard let window else { return }
        privacyScreen.frame = window.bounds
        privacyScreen.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        privacyScreen.backgroundColor = Palette.paper
        privacyScreen.isUserInteractionEnabled = false
        if privacyScreen.subviews.isEmpty {
            let stamp = UIImageView(image: UIImage(named: "Seal"))
            stamp.layer.cornerRadius = 14
            stamp.clipsToBounds = true
            stamp.bounds.size = CGSize(width: 64, height: 64)
            stamp.center = CGPoint(x: window.bounds.midX, y: window.bounds.midY)
            stamp.autoresizingMask = [.flexibleTopMargin, .flexibleBottomMargin, .flexibleLeftMargin, .flexibleRightMargin]
            privacyScreen.addSubview(stamp)
        }
        window.addSubview(privacyScreen)
    }
}
