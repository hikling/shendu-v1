import Network
import WebKit

/// Only the current document can bind a cache. Every operation checks the
/// cookie in the WK data store; neither its value nor its hash goes to JS.
@MainActor
final class CacheBridge: NSObject, WKScriptMessageHandlerWithReply, WKHTTPCookieStoreObserver {
    static let name = "shenduCache"
    // A replacement web view must run after an old view's final purge.
    private static let worker = DispatchQueue(label: "app.shendu.cache", qos: .utility)
    private weak var browser: WKWebView?
    private let origin: URL
    private let onAuthenticated: (@MainActor () -> Void)?
    private let cache = DeviceCache()
    private let network = NWPathMonitor()
    private var active: CacheScope?
    private var generation = UUID()
    private var pending = 0
    private var pendingBytes = 0

    init(origin: URL, onAuthenticated: (@MainActor () -> Void)? = nil) {
        self.origin = origin
        self.onAuthenticated = onAuthenticated
        super.init()
    }

    func attach(to browser: WKWebView) {
        self.browser = browser
        browser.configuration.websiteDataStore.httpCookieStore.add(self)
        network.start(queue: Self.worker)
    }

    func detach(purge: Bool) {
        browser?.configuration.websiteDataStore.httpCookieStore.remove(self)
        browser = nil
        network.cancel()
        resetDocument()
        if purge { Self.worker.async { [cache] in _ = cache.logout() } }
    }

    func resetDocument() {
        generation = UUID()
        active = nil
    }

    private func invalidate() {
        resetDocument()
        Self.worker.async { [cache] in _ = cache.logout() }
    }

    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        guard let active else { return }
        let ticket = generation
        cookieStore.getAllCookies { [weak self] cookies in
            guard let self, ticket == self.generation else { return }
            if CacheScope(origin: self.origin, account: active.account, cookies: cookies) != active {
                self.invalidate()
            }
        }
    }

    private func trusted(_ message: WKScriptMessage) -> Bool {
        let frame = message.frameInfo
        let source = frame.securityOrigin
        guard let browser, message.webView === browser, frame.isMainFrame,
              source.protocol == "https", source.host.lowercased() == origin.host?.lowercased(),
              (source.port == 0 ? 443 : source.port) == (origin.port ?? 443),
              let url = frame.request.url, url.scheme == "https", SiteURL.allows(url, origin: origin),
              let page = browser.url, page.scheme == "https", SiteURL.allows(page, origin: origin)
        else { return false }
        return true
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard trusted(message), let browser, let request = CacheRequest(message.body) else {
            replyHandler(false, nil)
            return
        }

        if request.op == .logout {
            // The server may have cleared its cookie before delivering the response.
            guard active == nil || request.account.isEmpty || active?.account == request.account else {
                replyHandler(false, nil)
                return
            }
            resetDocument()
            Self.worker.async { [cache] in
                let ok = cache.logout()
                DispatchQueue.main.async { replyHandler(ok, nil) }
            }
            return
        }

        let size = request.op == .get ? DeviceCache.maxValue : request.value.utf8.count
        guard (request.op == .open || request.account == active?.account),
              pending < 32, pendingBytes + size <= 24 * 1024 * 1024 else {
            replyHandler(request.miss, nil)
            return
        }
        if request.op == .open { resetDocument() }
        if request.op == .clear { generation = UUID() }
        let ticket = generation
        let cookies = browser.configuration.websiteDataStore.httpCookieStore
        pending += 1
        pendingBytes += size
        Task { @MainActor in
            defer {
                pending -= 1
                pendingBytes -= size
            }
            let result = await execute(request, cookies: cookies, ticket: ticket)
            replyHandler(result, nil)
        }
    }

    private func execute(_ request: CacheRequest, cookies: WKHTTPCookieStore, ticket: UUID) async -> Any {
        let initial = await cookies.allCookies()
        guard ticket == generation else { return request.miss }
        guard let owner = CacheScope(origin: origin, account: request.account, cookies: initial),
              request.op == .open || owner == active else {
            invalidate()
            return request.miss
        }
        let path = network.currentPath
        let wifi = path.status == .satisfied && path.usesInterfaceType(.wifi)
            && !path.isExpensive && !path.isConstrained
        let result: Any = await withCheckedContinuation { continuation in
            Self.worker.async { [cache] in
                continuation.resume(returning: request.run(on: cache, owner: owner, wifi: wifi))
            }
        }
        // A cookie can change while the worker decrypts an image or rebuilds
        // its index. Do not deliver results from the old document or session.
        let current = await cookies.allCookies()
        guard ticket == generation else { return request.miss }
        guard CacheScope(origin: origin, account: request.account, cookies: current) == owner else {
            invalidate()
            return request.miss
        }
        if request.op == .open && result as? Bool == true {
            let firstOpen = active == nil
            active = owner
            if firstOpen { onAuthenticated?() }
        }
        return result
    }
}
