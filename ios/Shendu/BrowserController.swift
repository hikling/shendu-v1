import UIKit
import WebKit

final class BrowserController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private var connection: Connection?
    private var page: WKWebView?
    private var chrome: GlassChrome?
    private var cache: CacheBridge?
    private var downloads: DownloadPresenter?
    private var setup: ConnectionController?
    private let bundleStore = ClientBundleStore()
    private let fluidSource = Bundle.main.url(forResource: "Fluid", withExtension: "js").flatMap {
        try? String(contentsOf: $0, encoding: .utf8)
    }
    private static func resource(_ name: String, _ type: String = "js") -> String? {
        guard let url = Bundle.main.url(forResource: name, withExtension: type, subdirectory: "Client") else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }

    private lazy var embeddedResources: ClientResources? = {
        guard let client = BrowserController.resource("Client"),
              let viewport = BrowserController.resource("Viewport"),
              let chrome = BrowserController.resource("GlassChrome"),
              let rules = BrowserController.resource("Rules", "json"),
              let fluid = fluidSource else { return nil }
        return ClientResources(version: "embedded", client: client, rules: rules,
                               viewport: viewport, chrome: chrome, fluid: fluid)
    }()
    private var activeResources: ClientResources?
    private var compiledRules: [String: WKContentRuleList] = [:]
    private var connectTicket = UUID()
    private var refreshingBundle = false

    private let spinner = UIActivityIndicatorView(style: .medium)
    private let recovery = UIStackView()
    private let message = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.paper
        spinner.color = Palette.teal
        spinner.hidesWhenStopped = true
        configureRecovery()
        NotificationCenter.default.addObserver(
            self, selector: #selector(willEnterForeground),
            name: UIApplication.willEnterForegroundNotification, object: nil
        )

        if let saved = Connection.saved() { connect(saved) } else { presentSettings() }
    }

    @objc func presentSettings() {
        guard setup == nil, presentedViewController == nil else { return }
        let settings = ConnectionController()
        settings.initial = connection
        settings.onConnect = { [weak self] choice in
            self?.closeSettings()
            self?.connect(choice)
        }
        if connection != nil {
            settings.onCancel = { [weak self] in self?.closeSettings() }
        }
        setup = settings
        view.endEditing(true)
        addChild(settings)
        settings.view.frame = view.bounds
        settings.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        settings.view.accessibilityViewIsModal = true
        view.addSubview(settings.view)
        settings.didMove(toParent: self)
        UIAccessibility.post(notification: .screenChanged, argument: nil)
    }

    private func closeSettings() {
        setup?.willMove(toParent: nil)
        setup?.view.removeFromSuperview()
        setup?.removeFromParent()
        setup = nil
        UIAccessibility.post(notification: .screenChanged, argument: nil)
    }

    private func applyMode(_ enabled: Bool, resources: ClientResources, to controller: WKUserContentController) {
        controller.removeAllUserScripts()
        controller.addUserScript(WKUserScript(source: resources.viewport, injectionTime: .atDocumentStart,
                                              forMainFrameOnly: true))
        controller.addUserScript(WKUserScript(source: resources.client, injectionTime: .atDocumentEnd,
                                              forMainFrameOnly: true))
        controller.addUserScript(WKUserScript(source: resources.chrome, injectionTime: .atDocumentEnd,
                                              forMainFrameOnly: true, in: .defaultClient))
        if enabled {
            controller.addUserScript(WKUserScript(source: resources.fluid, injectionTime: .atDocumentStart,
                                                  forMainFrameOnly: true))
        }
    }

    private func teardownWebView(purgeCache: Bool) {
        page?.navigationDelegate = nil
        page?.uiDelegate = nil
        page?.stopLoading()
        page?.configuration.userContentController.removeScriptMessageHandler(
            forName: GlassChrome.name, contentWorld: .defaultClient
        )
        for name in [CacheBridge.name, ReceiptVision.name] {
            page?.configuration.userContentController.removeScriptMessageHandler(forName: name, contentWorld: .page)
        }
        cache?.detach(purge: purgeCache)
        cache = nil
        chrome?.detach()
        chrome = nil
        page?.removeFromSuperview()
        page = nil
        downloads?.cancelAll()
    }

    private func connect(_ choice: Connection) {
        if let page, let previous = connection, previous.origin == choice.origin,
           previous.smooth != choice.smooth, let resources = activeResources {
            // Do not navigate or recreate mounted inputs when only changing appearance.
            applyMode(choice.smooth, resources: resources, to: page.configuration.userContentController)
            let restore = "window.dispatchEvent(new Event('shendu:restore-effects'));"
            page.evaluateJavaScript(choice.smooth ? resources.fluid : restore, completionHandler: nil)
            connection = choice
            if recovery.isHidden && !spinner.isAnimating { choice.remember() }
            return
        }
        teardownWebView(purgeCache: connection?.origin != choice.origin)
        connection = choice
        let ticket = UUID()
        connectTicket = ticket
        recovery.isHidden = true
        spinner.startAnimating()
        let hasCached = bundleStore.cached(for: choice.origin) != nil
        let syncTimeout: TimeInterval = hasCached ? 4.0 : 12.0
        Task { @MainActor [weak self] in
            guard let self else { return }
            let synced = await self.bundleStore.sync(origin: choice.origin, timeout: syncTimeout)
            guard self.connectTicket == ticket, self.connection == choice else { return }
            guard let resources = synced?.resources ?? self.embeddedResources else {
                self.fail("缺少显示资源，请重新安装客户端。")
                return
            }
            self.mountWebView(for: choice, resources: resources, ticket: ticket)
        }
    }

    private func mountWebView(for choice: Connection, resources: ClientResources, ticket: UUID) {
        activeResources = resources
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.ignoresViewportScaleLimits = false
        applyMode(choice.smooth, resources: resources, to: config.userContentController)
        let material = GlassChrome(origin: choice.origin) { [weak self] webView in
            self?.clientReady(webView)
        }
        config.userContentController.addScriptMessageHandler(material, contentWorld: .defaultClient,
                                                             name: GlassChrome.name)
        let storage = CacheBridge(origin: choice.origin) { [weak self] in
            self?.checkBundleUpdateInBackground()
        }
        let vision = ReceiptVision(origin: choice.origin)
        config.userContentController.addScriptMessageHandler(storage, contentWorld: .page, name: CacheBridge.name)
        config.userContentController.addScriptMessageHandler(vision, contentWorld: .page, name: ReceiptVision.name)
        let browser = WKWebView(frame: view.bounds, configuration: config)
        storage.attach(to: browser)
        cache = storage
        page = browser
        chrome = material
        downloads = DownloadPresenter(presenter: self, origin: choice.origin)
        browser.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        browser.backgroundColor = Palette.paper
        browser.underPageBackgroundColor = Palette.paper
        browser.scrollView.backgroundColor = Palette.paper
        // The bundled layout accounts for safe-area insets and the keyboard.
        browser.scrollView.contentInsetAdjustmentBehavior = .never
        browser.scrollView.delaysContentTouches = false
        browser.scrollView.canCancelContentTouches = true
        // A two-finger pinch must not start a pan that steals the next tap.
        browser.scrollView.panGestureRecognizer.maximumNumberOfTouches = 1
        lockScale(browser)
        browser.navigationDelegate = self
        browser.uiDelegate = self
        browser.allowsBackForwardNavigationGestures = false
        browser.allowsLinkPreview = false
        view.insertSubview(browser, at: 0)
        material.attach(above: browser)
        recovery.isHidden = true
        spinner.startAnimating()
        let ruleKey = resources.rulesIdentifier
        if let existingRules = compiledRules[ruleKey] {
            load(browser, origin: choice.origin, rules: existingRules)
            return
        }
        // Compile the asset list before the first navigation. A second page
        // controller from an older installation must never bind these inputs.
        WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: ruleKey, encodedContentRuleList: resources.rules
        ) { [weak self, weak browser] rules, _ in
            guard let self, let browser, self.connectTicket == ticket, self.page === browser else { return }
            guard let rules else {
                self.fail("无法准备客户端界面，请重试或重新安装。")
                return
            }
            self.compiledRules[ruleKey] = rules
            self.load(browser, origin: choice.origin, rules: rules)
        }
    }

    @objc private func willEnterForeground() {
        checkBundleUpdateInBackground()
    }

    private func checkBundleUpdateInBackground() {
        guard !refreshingBundle, setup == nil, presentedViewController == nil,
              !spinner.isAnimating, recovery.isHidden,
              let choice = connection, let currentBrowser = page else { return }
        let previousVersion = activeResources?.version
        let ticket = connectTicket
        refreshingBundle = true
        Task { @MainActor [weak self, weak currentBrowser] in
            guard let self else { return }
            defer { self.refreshingBundle = false }
            guard let synced = await self.bundleStore.sync(origin: choice.origin, timeout: 6.0),
                  self.connectTicket == ticket,
                  self.connection == choice,
                  let currentBrowser,
                  self.page === currentBrowser,
                  self.setup == nil,
                  self.presentedViewController == nil,
                  synced.resources.version != previousVersion else {
                return
            }
            let updatedResources = synced.resources
            let probe = "typeof window.__shenduCanHotReload === 'function' ? Boolean(window.__shenduCanHotReload()) : Boolean(document.querySelector('#auth-form'))"
            currentBrowser.evaluateJavaScript(probe) { [weak self, weak currentBrowser] result, _ in
                guard let self, let currentBrowser,
                      self.connectTicket == ticket,
                      self.connection == choice,
                      self.page === currentBrowser,
                      self.setup == nil,
                      self.presentedViewController == nil,
                      result as? Bool == true else {
                    return
                }
                self.teardownWebView(purgeCache: false)
                let nextTicket = UUID()
                self.connectTicket = nextTicket
                self.mountWebView(for: choice, resources: updatedResources, ticket: nextTicket)
            }
        }
    }

    private func load(_ browser: WKWebView, origin: URL, rules: WKContentRuleList) {
        browser.configuration.userContentController.add(rules)
        browser.load(URLRequest(url: origin, timeoutInterval: 25))
    }

    private func lockScale(_ browser: WKWebView) {
        browser.pageZoom = 1
        browser.scrollView.minimumZoomScale = 1
        browser.scrollView.maximumZoomScale = 1
        browser.scrollView.pinchGestureRecognizer?.isEnabled = false
    }

    private func configureRecovery() {
        recovery.axis = .vertical
        recovery.alignment = .center
        recovery.spacing = 14
        recovery.isHidden = true
        message.textColor = Palette.ink
        message.textAlignment = .center
        message.numberOfLines = 0
        message.font = .preferredFont(forTextStyle: .body)
        message.adjustsFontForContentSizeCategory = true
        recovery.addArrangedSubview(message)
        var retryStyle = UIButton.Configuration.filled()
        retryStyle.baseBackgroundColor = Palette.teal
        retryStyle.baseForegroundColor = Palette.onAccent
        let retry = UIButton(configuration: retryStyle)
        retry.setTitle("重新连接", for: .normal)
        retry.addTarget(self, action: #selector(reconnect), for: .touchUpInside)
        let edit = UIButton(type: .system)
        edit.setTitle("更改服务器地址", for: .normal)
        edit.addTarget(self, action: #selector(presentSettings), for: .touchUpInside)
        for button in [retry, edit] {
            button.heightAnchor.constraint(greaterThanOrEqualToConstant: 46).isActive = true
            recovery.addArrangedSubview(button)
        }
        let safe = view.safeAreaLayoutGuide
        for child in [spinner as UIView, recovery as UIView] {
            child.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(child)
            NSLayoutConstraint.activate([
                child.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
                child.centerYAnchor.constraint(equalTo: safe.centerYAnchor),
                child.widthAnchor.constraint(lessThanOrEqualTo: safe.widthAnchor, constant: -48)
            ])
        }
    }

    @objc private func reconnect() {
        if let connection { connect(connection) }
    }

    private func fail(_ text: String) {
        spinner.stopAnimating()
        chrome?.hide()
        page?.endEditing(true)
        page?.isHidden = true
        message.text = text
        recovery.isHidden = false
    }

    private func loadFailed(_ error: Error) {
        let failure = error as NSError
        // Cancelled actions include downloads and intercepted external links.
        if failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled { return }
        if failure.domain == "WebKitErrorDomain" && failure.code == 102 { return }
        fail("暂时无法打开慎独。\n请检查网络、服务器地址和 HTTPS 证书。")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard webView === page else { return }
        loadFailed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard webView === page else { return }
        loadFailed(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === page else { return }
        fail("页面已停止运行，请重新连接。")
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        if webView === page {
            cache?.resetDocument()
            chrome?.hide()
        }
    }

    private func clientReady(_ browser: WKWebView) {
        guard browser === page, spinner.isAnimating else { return }
        lockScale(browser)
        spinner.stopAnimating()
        recovery.isHidden = true
        browser.isHidden = false
        connection?.remember()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let origin = connection?.origin, let url = webView.url,
              SiteURL.allows(url, origin: origin) else { return }
        guard webView === page else { return }
        lockScale(webView)
        guard spinner.isAnimating else { return }
        // A same-document navigation during startup can interrupt a one-off
        // evaluateJavaScript. The isolated script signals readiness directly.
        // Only probe a quiet, still-pending document as a compatibility fallback.
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self, weak webView] in
            guard let self, let webView, self.page === webView, self.spinner.isAnimating,
                  !webView.isLoading else { return }
            webView.evaluateJavaScript("document.documentElement.dataset.shenduClient === 'iphone'") {
                [weak self, weak webView] result, _ in
                guard let self, let webView, self.page === webView, self.spinner.isAnimating,
                      !webView.isLoading else { return }
                if result as? Bool == true { self.clientReady(webView) }
                else { self.fail("未能加载慎独界面。\n请核对服务器地址和版本后重试。") }
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let origin = connection?.origin else {
            decisionHandler(.cancel)
            return
        }
        if !SiteURL.allows(url, origin: origin) {
            decisionHandler(.cancel)
            if action.navigationType == .linkActivated, url.scheme == "https", url.user == nil,
               url.password == nil, url.host != nil, action.sourceFrame.isMainFrame {
                UIApplication.shared.open(url)
            } else if action.targetFrame?.isMainFrame == true && spinner.isAnimating {
                fail("站点跳转到了其他地址。\n请填写慎独实际使用的 HTTPS 域名。")
            }
            return
        }
        // A first-party settings row opens the native screen without installing
        // a global touch recognizer or letting the web page change preferences.
        if url.scheme == "https", url.path == "/.shendu/iphone-settings" {
            decisionHandler(.cancel)
            if webView === page, action.navigationType == .linkActivated,
               action.sourceFrame.isMainFrame, action.targetFrame?.isMainFrame == true {
                presentSettings()
            }
            return
        }
        if action.shouldPerformDownload || url.scheme == "blob" {
            decisionHandler(.download)
        } else if action.targetFrame == nil {
            decisionHandler(.cancel)
            webView.load(action.request)
        } else {
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void) {
        guard let url = response.response.url, let origin = connection?.origin,
              SiteURL.allows(url, origin: origin) else {
            decisionHandler(.cancel)
            if response.isForMainFrame && spinner.isAnimating { fail("请确认服务器的最终地址。") }
            return
        }
        if let http = response.response as? HTTPURLResponse,
           response.isForMainFrame, http.statusCode >= 400 {
            decisionHandler(.cancel)
            fail("站点暂时无法访问（\(http.statusCode)）。\n请核对地址或稍后重试。")
            return
        }
        // A download or no-content response cannot complete the first page load.
        if response.isForMainFrame && spinner.isAnimating {
            let status = (response.response as? HTTPURLResponse)?.statusCode
            if status == 204 || status == 205 || !response.canShowMIMEType {
                decisionHandler(.cancel)
                fail("服务器未返回可显示的页面。\n请核对慎独的 HTTPS 地址。")
                return
            }
        }
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        downloads?.accept(download)
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        downloads?.accept(download)
    }

    // The journal uses native JS confirmation for unsaved changes. Always complete
    // each dialog exactly once, including when a share or settings sheet is open.
    private func dialog(_ text: String, frame: WKFrameInfo, cancel: Bool,
                        input: String? = nil, completion: @escaping @MainActor @Sendable (String?) -> Void) {
        guard frame.isMainFrame, presentedViewController == nil, setup == nil,
              view.window != nil, let host = connection?.origin.host else { completion(nil); return }
        let alert = UIAlertController(title: host, message: text, preferredStyle: .alert)
        if let input { alert.addTextField { $0.text = input } }
        if cancel {
            alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completion(nil) })
        }
        alert.addAction(UIAlertAction(title: "确定", style: .default) { [weak alert] _ in
            completion(alert?.textFields?.first?.text ?? "")
        })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable () -> Void) {
        dialog(message, frame: frame, cancel: false) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (Bool) -> Void) {
        dialog(message, frame: frame, cancel: true) { completionHandler($0 != nil) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping @MainActor @Sendable (String?) -> Void) {
        dialog(prompt, frame: frame, cancel: true, input: defaultText ?? "", completion: completionHandler)
    }
}
