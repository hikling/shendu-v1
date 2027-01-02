import UIKit
import WebKit

private final class OfflineAssetBox: @unchecked Sendable {
    private let lock = NSLock()
    private var loaded = false
    private var assets: [String: [String: String]] = [:]
    private var waiters: [([String: [String: String]]) -> Void] = []

    func finish(_ value: [String: [String: String]]) {
        lock.lock()
        assets = value
        loaded = true
        let callbacks = waiters
        waiters.removeAll()
        lock.unlock()
        for callback in callbacks { callback(value) }
    }

    func read(_ completion: @escaping @Sendable ([String: [String: String]]) -> Void) {
        lock.lock()
        if loaded {
            let current = assets
            lock.unlock()
            completion(current)
            return
        }
        waiters.append(completion)
        lock.unlock()
    }
}

/// Read-only bridge serving verified local illustrations from the cached offline
/// pack directly into same-origin Blob ObjectURLs with zero network requests.
@MainActor
private final class AssetBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let name = "shenduAssets"
    private static let worker = DispatchQueue(label: "app.shendu.assets", qos: .userInitiated)

    private weak var browser: WKWebView?
    private let origin: URL
    private let box = OfflineAssetBox()

    init(origin: URL, store: ClientBundleStore, enabled: Bool) {
        self.origin = origin
        super.init()
        if enabled {
            let box = self.box
            Self.worker.async {
                let loaded = store.loadOfflineAssets(for: origin) ?? [:]
                box.finish(loaded)
            }
        } else {
            box.finish([:])
        }
    }

    func attach(to browser: WKWebView) {
        self.browser = browser
    }

    func detach() {
        browser = nil
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        let frame = message.frameInfo
        let source = frame.securityOrigin
        guard let browser, message.webView === browser, frame.isMainFrame,
              source.protocol == "https", source.host.lowercased() == origin.host?.lowercased(),
              (source.port == 0 ? 443 : source.port) == (origin.port ?? 443),
              let url = frame.request.url, url.scheme == "https", SiteURL.allows(url, origin: origin),
              let body = message.body as? [String: Any],
              body["op"] as? String == "all" else {
            replyHandler([:], nil)
            return
        }
        box.read { assets in
            DispatchQueue.main.async {
                replyHandler(assets, nil)
            }
        }
    }
}

/// Lets the non-intrusive cloud-update banner apply an already downloaded
/// and verified offline bundle without losing session cookies.
@MainActor
private final class BundleControlBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let name = "shenduBundle"
    private weak var browser: WKWebView?
    private let origin: URL
    private let onApply: @MainActor () -> Void

    init(origin: URL, onApply: @escaping @MainActor () -> Void) {
        self.origin = origin
        self.onApply = onApply
        super.init()
    }

    func attach(to browser: WKWebView) {
        self.browser = browser
    }

    func detach() {
        browser = nil
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        let frame = message.frameInfo
        let source = frame.securityOrigin
        guard let browser, message.webView === browser, frame.isMainFrame,
              source.protocol == "https", source.host.lowercased() == origin.host?.lowercased(),
              (source.port == 0 ? 443 : source.port) == (origin.port ?? 443),
              let url = frame.request.url, url.scheme == "https", SiteURL.allows(url, origin: origin),
              message.body as? String == "apply" else {
            replyHandler(false, nil)
            return
        }
        replyHandler(true, nil)
        onApply()
    }
}

@MainActor
private final class BundleSyncProgressView: UIView {
    private let titleLabel = UILabel()
    private let stageLabel = UILabel()
    private let progressBar = UIProgressView(progressViewStyle: .default)
    private let detailLabel = UILabel()
    private let percentLabel = UILabel()

    override init(frame: CGRect) {
        super.init(frame: frame)
        accessibilityIdentifier = "bundle.sync.panel"

        let material = PhoneMaterial.panel(radius: 26)
        material.isUserInteractionEnabled = false
        material.translatesAutoresizingMaskIntoConstraints = false
        addSubview(material)

        let seal = UIImageView(image: UIImage(named: "Seal"))
        seal.clipsToBounds = true
        seal.layer.cornerRadius = 9
        seal.layer.cornerCurve = .continuous
        seal.translatesAutoresizingMaskIntoConstraints = false
        seal.widthAnchor.constraint(equalToConstant: 36).isActive = true
        seal.heightAnchor.constraint(equalToConstant: 36).isActive = true

        titleLabel.text = "正在同步本地资源包"
        titleLabel.font = .preferredFont(forTextStyle: .headline)
        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.textColor = Palette.ink
        titleLabel.numberOfLines = 1

        let header = UIStackView(arrangedSubviews: [seal, titleLabel])
        header.axis = .horizontal
        header.alignment = .center
        header.spacing = 11

        stageLabel.font = .preferredFont(forTextStyle: .footnote)
        stageLabel.adjustsFontForContentSizeCategory = true
        stageLabel.textColor = Palette.note
        stageLabel.numberOfLines = 2

        progressBar.progressTintColor = Palette.teal
        progressBar.trackTintColor = Palette.ink.withAlphaComponent(0.12)
        progressBar.clipsToBounds = true
        progressBar.layer.cornerRadius = 3
        progressBar.translatesAutoresizingMaskIntoConstraints = false
        progressBar.heightAnchor.constraint(equalToConstant: 6).isActive = true

        detailLabel.font = .monospacedDigitSystemFont(ofSize: 12.5, weight: .regular)
        detailLabel.textColor = Palette.note
        detailLabel.numberOfLines = 1

        percentLabel.font = .monospacedDigitSystemFont(ofSize: 13, weight: .semibold)
        percentLabel.textColor = Palette.teal
        percentLabel.textAlignment = .right
        percentLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

        let metrics = UIStackView(arrangedSubviews: [detailLabel, UIView(), percentLabel])
        metrics.axis = .horizontal
        metrics.alignment = .center
        metrics.spacing = 8

        let stack = UIStackView(arrangedSubviews: [header, stageLabel, progressBar, metrics])
        stack.axis = .vertical
        stack.spacing = 11
        stack.setCustomSpacing(14, after: stageLabel)
        stack.isLayoutMarginsRelativeArrangement = true
        stack.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 22, leading: 22, bottom: 20, trailing: 22)
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)

        NSLayoutConstraint.activate([
            material.leadingAnchor.constraint(equalTo: leadingAnchor),
            material.trailingAnchor.constraint(equalTo: trailingAnchor),
            material.topAnchor.constraint(equalTo: topAnchor),
            material.bottomAnchor.constraint(equalTo: bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor),
            stack.topAnchor.constraint(equalTo: topAnchor),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor)
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    func apply(_ progress: ClientSyncProgress, host: String?) {
        switch progress.stage {
        case .connecting:
            stageLabel.text = host.map { "正在连接 \($0) 并读取资源清单…" } ?? "正在连接服务器并读取资源清单…"
            progressBar.setProgress(0.04, animated: false)
            detailLabel.text = "拉取后永久缓存于本机"
            percentLabel.text = "准备中"

        case .downloading(let received, let total):
            stageLabel.text = "正在拉取全部代码与高清插画到本地…"
            let recvMB = Double(received) / 1_048_576.0
            if total > 0 {
                let ratio = min(1.0, max(0.05, Float(received) / Float(total)))
                progressBar.setProgress(ratio, animated: true)
                let totalMB = Double(total) / 1_048_576.0
                detailLabel.text = String(format: "%.1f / %.1f MB", recvMB, totalMB)
                let pct = min(99, max(1, Int((Double(received) / Double(total) * 100.0).rounded())))
                percentLabel.text = "\(pct)%"
            } else {
                progressBar.setProgress(0.5, animated: true)
                detailLabel.text = String(format: "已下载 %.1f MB", recvMB)
                percentLabel.text = "下载中"
            }

        case .verifying:
            stageLabel.text = "正在校验 SHA-256 完整性并写入本机缓存…"
            progressBar.setProgress(1.0, animated: true)
            detailLabel.text = "日常打开将直接从本机秒开"
            percentLabel.text = "100%"
        }
    }
}

final class BrowserController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private var connection: Connection?
    private var page: WKWebView?
    private var chrome: GlassChrome?
    private var cache: CacheBridge?
    private var assetBridge: AssetBridge?
    private var bundleControl: BundleControlBridge?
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
                               viewport: viewport, chrome: chrome, fluid: fluid,
                               hasOfflineAssets: false)
    }()
    private var activeResources: ClientResources?
    private var compiledRules: [String: WKContentRuleList] = [:]
    private var connectTicket = UUID()
    private var idleCheckTask: Task<Void, Never>?
    private var refreshingBundle = false
    private var lastVersionCheckAt = Date.distantPast
    private var lastForceSync = false

    private let spinner = UIActivityIndicatorView(style: .medium)
    private let syncCard = BundleSyncProgressView(frame: .zero)
    private let recovery = UIStackView()
    private let message = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.paper
        spinner.color = Palette.teal
        spinner.hidesWhenStopped = true
        syncCard.isHidden = true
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
            self?.connect(choice, forceSync: false)
        }
        settings.onForceSync = { [weak self] choice in
            self?.closeSettings()
            self?.connect(choice, forceSync: true)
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
        idleCheckTask?.cancel()
        idleCheckTask = nil
        page?.navigationDelegate = nil
        page?.uiDelegate = nil
        page?.stopLoading()
        page?.configuration.userContentController.removeScriptMessageHandler(
            forName: GlassChrome.name, contentWorld: .defaultClient
        )
        for name in [CacheBridge.name, ReceiptVision.name, AssetBridge.name, BundleControlBridge.name] {
            page?.configuration.userContentController.removeScriptMessageHandler(forName: name, contentWorld: .page)
        }
        cache?.detach(purge: purgeCache)
        cache = nil
        assetBridge?.detach()
        assetBridge = nil
        bundleControl?.detach()
        bundleControl = nil
        chrome?.detach()
        chrome = nil
        page?.removeFromSuperview()
        page = nil
        downloads?.cancelAll()
    }

    private func connect(_ choice: Connection, forceSync: Bool = false) {
        if !forceSync, let page, let previous = connection, previous.origin == choice.origin,
           previous.smooth != choice.smooth, let resources = activeResources {
            // Do not navigate or recreate mounted inputs when only changing appearance.
            applyMode(choice.smooth, resources: resources, to: page.configuration.userContentController)
            let restore = "window.dispatchEvent(new Event('shendu:restore-effects'));"
            page.evaluateJavaScript(choice.smooth ? resources.fluid : restore, completionHandler: nil)
            connection = choice
            if recovery.isHidden && !spinner.isAnimating && syncCard.isHidden { choice.remember() }
            return
        }
        teardownWebView(purgeCache: connection?.origin != choice.origin)
        connection = choice
        lastForceSync = forceSync
        let ticket = UUID()
        connectTicket = ticket
        recovery.isHidden = true

        // Instant zero-network launch whenever the full bundle is already cached on disk.
        if !forceSync, let cached = bundleStore.cached(for: choice.origin) {
            syncCard.isHidden = true
            spinner.startAnimating()
            mountWebView(for: choice, resources: cached, ticket: ticket)
            return
        }

        // First-time connection for this server (or manual re-sync): stream & verify
        // the complete offline resource pack with a visible native UIKit progress bar.
        spinner.stopAnimating()
        let host = choice.origin.host
        syncCard.apply(.init(stage: .connecting), host: host)
        syncCard.isHidden = false

        Task { @MainActor [weak self] in
            guard let self else { return }
            let outcome = await self.bundleStore.sync(
                origin: choice.origin,
                timeout: 15.0,
                force: forceSync,
                onProgress: { [weak self] progress in
                    Task { @MainActor [weak self] in
                        guard let self, self.connectTicket == ticket, !self.syncCard.isHidden else { return }
                        self.syncCard.apply(progress, host: host)
                    }
                }
            )
            guard self.connectTicket == ticket, self.connection == choice else { return }
            self.syncCard.isHidden = true

            switch outcome {
            case .ready(let resources, _):
                self.lastForceSync = false
                self.lastVersionCheckAt = Date()
                self.mountWebView(for: choice, resources: resources, ticket: ticket)

            case .legacyServerWithoutEndpoint:
                guard let fallback = self.embeddedResources else {
                    self.fail("缺少显示资源，请重新安装客户端。")
                    return
                }
                self.lastForceSync = false
                self.mountWebView(for: choice, resources: fallback, ticket: ticket)

            case .failed:
                self.fail(forceSync
                    ? "同步云端资源包未完成。\n请检查网络连接或服务器状态后重试。"
                    : "无法从服务器拉取离线资源包。\n请检查网络、服务器地址和 HTTPS 证书后重试。")
            }
        }
    }

    private func applyCachedBundleReload() {
        guard let choice = connection,
              let cached = bundleStore.cached(for: choice.origin) else { return }
        teardownWebView(purgeCache: false)
        let nextTicket = UUID()
        connectTicket = nextTicket
        mountWebView(for: choice, resources: cached, ticket: nextTicket)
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
        let storage = CacheBridge(origin: choice.origin)
        let assets = AssetBridge(origin: choice.origin, store: bundleStore, enabled: resources.hasOfflineAssets)
        let control = BundleControlBridge(origin: choice.origin) { [weak self] in
            self?.applyCachedBundleReload()
        }
        let vision = ReceiptVision(origin: choice.origin)
        config.userContentController.addScriptMessageHandler(storage, contentWorld: .page, name: CacheBridge.name)
        config.userContentController.addScriptMessageHandler(assets, contentWorld: .page, name: AssetBridge.name)
        config.userContentController.addScriptMessageHandler(control, contentWorld: .page, name: BundleControlBridge.name)
        config.userContentController.addScriptMessageHandler(vision, contentWorld: .page, name: ReceiptVision.name)
        let browser = WKWebView(frame: view.bounds, configuration: config)
        storage.attach(to: browser)
        assets.attach(to: browser)
        control.attach(to: browser)
        cache = storage
        assetBridge = assets
        bundleControl = control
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
        syncCard.isHidden = true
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

    private func scheduleIdleBundleCheck(ticket: UUID) {
        idleCheckTask?.cancel()
        idleCheckTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 6_000_000_000)
            guard !Task.isCancelled, let self, self.connectTicket == ticket else { return }
            self.checkBundleUpdateInBackground()
        }
    }

    @objc private func willEnterForeground() {
        guard Date().timeIntervalSince(lastVersionCheckAt) >= 30 else { return }
        checkBundleUpdateInBackground()
    }

    private func checkBundleUpdateInBackground() {
        guard !refreshingBundle, setup == nil, presentedViewController == nil,
              !spinner.isAnimating, syncCard.isHidden, recovery.isHidden,
              let choice = connection, let currentBrowser = page else { return }
        let previousVersion = activeResources?.version
        let hadOfflineAssets = activeResources?.hasOfflineAssets ?? false
        let ticket = connectTicket
        refreshingBundle = true
        lastVersionCheckAt = Date()

        Task { @MainActor [weak self, weak currentBrowser] in
            guard let self else { return }
            defer { self.refreshingBundle = false }

            // Fast ~240-byte version check first: zero heavy work when cloud is unchanged.
            guard let remoteVersion = await self.bundleStore.checkRemoteVersion(origin: choice.origin, timeout: 5.0),
                  (remoteVersion != previousVersion || !hadOfflineAssets) else {
                return
            }

            let outcome = await self.bundleStore.sync(origin: choice.origin, timeout: 20.0, force: false)
            guard case .ready(let updatedResources, let updated) = outcome,
                  updated,
                  self.connectTicket == ticket,
                  self.connection == choice,
                  let currentBrowser,
                  self.page === currentBrowser,
                  self.setup == nil,
                  self.presentedViewController == nil else {
                return
            }

            let idleAuthProbe = "Boolean(document.querySelector('#auth-form')) && !document.activeElement?.matches?.('input,textarea,select')"
            currentBrowser.evaluateJavaScript(idleAuthProbe) { [weak self, weak currentBrowser] result, _ in
                guard let self, let currentBrowser,
                      self.connectTicket == ticket,
                      self.connection == choice,
                      self.page === currentBrowser,
                      self.setup == nil,
                      self.presentedViewController == nil else {
                    return
                }
                if result as? Bool == true {
                    self.teardownWebView(purgeCache: false)
                    let nextTicket = UUID()
                    self.connectTicket = nextTicket
                    self.mountWebView(for: choice, resources: updatedResources, ticket: nextTicket)
                } else {
                    let bannerScript = "typeof window.__shenduNotifyBundleUpdated === 'function' && window.__shenduNotifyBundleUpdated();"
                    currentBrowser.evaluateJavaScript(bannerScript, completionHandler: nil)
                }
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
        syncCard.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(syncCard)
        let idealSyncWidth = syncCard.widthAnchor.constraint(equalToConstant: 336)
        idealSyncWidth.priority = .defaultHigh
        NSLayoutConstraint.activate([
            syncCard.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            syncCard.centerYAnchor.constraint(equalTo: safe.centerYAnchor),
            syncCard.widthAnchor.constraint(lessThanOrEqualTo: safe.widthAnchor, constant: -40),
            idealSyncWidth
        ])
    }

    @objc private func reconnect() {
        if let connection { connect(connection, forceSync: lastForceSync) }
    }

    private func fail(_ text: String) {
        spinner.stopAnimating()
        syncCard.isHidden = true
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
        syncCard.isHidden = true
        recovery.isHidden = true
        browser.isHidden = false
        connection?.remember()
        scheduleIdleBundleCheck(ticket: connectTicket)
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
