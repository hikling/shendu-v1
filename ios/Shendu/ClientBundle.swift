import CryptoKit
import Foundation

struct ClientResources: Equatable, Sendable {
    static let requiredFiles = ["Client.js", "Fluid.js", "GlassChrome.js", "Rules.json", "Viewport.js"]

    let version: String
    let client: String
    let rules: String
    let viewport: String
    let chrome: String
    let fluid: String

    var rulesIdentifier: String {
        let digest = ClientBundleStore.sha256Hex(Data(rules.utf8))
        return "ShenduClient-" + String(digest.prefix(16))
    }
}

struct ClientBundleManifest: Codable, Equatable, Sendable {
    struct FileSpec: Codable, Equatable, Sendable {
        let bytes: Int
        let sha256: String
    }

    let schema: Int
    let bundleSha256: String
    let files: [String: FileSpec]
}

private final class SameOriginRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    let origin: URL

    init(origin: URL) {
        self.origin = origin
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        guard let url = request.url, SiteURL.allows(url, origin: origin) else {
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }
}

/// Pulls, verifies (SHA-256 + content invariants) and caches the first-party
/// iPhone UI bundle per HTTPS server origin so cloud updates take effect
/// without reinstalling the carrier IPA.
final class ClientBundleStore: @unchecked Sendable {
    static let maxManifestBytes = 32 * 1024
    static let maxClientBytes = 12 * 1024 * 1024
    static let maxHelperBytes = 512 * 1024

    private let root: URL
    private let lock = NSLock()

    init(root: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ShenduClientBundle-v1", isDirectory: true)) {
        self.root = root
    }

    static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func isHex64(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }
    }

    static func endpoint(_ name: String, origin: URL, version: String? = nil) -> URL? {
        guard !name.isEmpty, !name.contains("/"), !name.contains("\\"), !name.contains(".."),
              SiteURL.allows(origin, origin: origin),
              var parts = URLComponents(url: origin, resolvingAgainstBaseURL: false) else { return nil }
        parts.path = "/iphone-client/" + name
        parts.queryItems = version.map { [URLQueryItem(name: "v", value: $0)] }
        parts.fragment = nil
        guard let url = parts.url, SiteURL.allows(url, origin: origin) else { return nil }
        return url
    }

    static func parseManifest(_ data: Data) -> ClientBundleManifest? {
        guard (2...maxManifestBytes).contains(data.count),
              let manifest = try? JSONDecoder().decode(ClientBundleManifest.self, from: data),
              manifest.schema == 1,
              isHex64(manifest.bundleSha256),
              Set(manifest.files.keys) == Set(ClientResources.requiredFiles) else {
            return nil
        }
        var summary = ""
        for name in ClientResources.requiredFiles {
            guard let spec = manifest.files[name], isHex64(spec.sha256) else { return nil }
            let bounds = (name == "Client.js") ? (256...maxClientBytes) : (16...maxHelperBytes)
            guard bounds.contains(spec.bytes) else { return nil }
            summary += "\(name):\(spec.sha256)\n"
        }
        guard sha256Hex(Data(summary.utf8)) == manifest.bundleSha256 else { return nil }
        return manifest
    }

    static func validate(manifest: ClientBundleManifest, files: [String: Data]) -> ClientResources? {
        var texts = [String: String]()
        for name in ClientResources.requiredFiles {
            guard let spec = manifest.files[name],
                  let raw = files[name],
                  raw.count == spec.bytes,
                  sha256Hex(raw) == spec.sha256,
                  let text = String(data: raw, encoding: .utf8),
                  !text.isEmpty else {
                return nil
            }
            texts[name] = text
        }
        guard let client = texts["Client.js"],
              client.contains("shendu-client"),
              client.contains("shenduClient"),
              let rulesText = texts["Rules.json"],
              let rulesData = files["Rules.json"],
              let rules = (try? JSONSerialization.jsonObject(with: rulesData)) as? [[String: Any]],
              (1...256).contains(rules.count),
              rules.allSatisfy({ rule in
                  guard let trigger = rule["trigger"] as? [String: Any],
                        let filter = trigger["url-filter"] as? String, !filter.isEmpty,
                        let action = rule["action"] as? [String: Any],
                        action["type"] as? String == "block" else { return false }
                  return true
              }),
              let viewport = texts["Viewport.js"],
              let chrome = texts["GlassChrome.js"],
              let fluid = texts["Fluid.js"] else {
            return nil
        }
        return ClientResources(version: manifest.bundleSha256, client: client, rules: rulesText,
                               viewport: viewport, chrome: chrome, fluid: fluid)
    }

    private func directory(for origin: URL) -> URL? {
        guard SiteURL.allows(origin, origin: origin) else { return nil }
        let key = Self.sha256Hex(Data(origin.absoluteString.utf8))
        return root.appendingPathComponent(key, isDirectory: true)
    }

    func cached(for origin: URL) -> ClientResources? {
        guard let folder = directory(for: origin) else { return nil }
        lock.lock()
        defer { lock.unlock() }
        let fm = FileManager.default
        guard fm.fileExists(atPath: folder.path) else { return nil }
        let manifestURL = folder.appendingPathComponent("manifest.json")
        guard let manifestData = try? Data(contentsOf: manifestURL),
              let manifest = Self.parseManifest(manifestData) else {
            try? fm.removeItem(at: folder)
            return nil
        }
        var rawFiles = [String: Data]()
        for name in ClientResources.requiredFiles {
            guard let data = try? Data(contentsOf: folder.appendingPathComponent(name)) else {
                try? fm.removeItem(at: folder)
                return nil
            }
            rawFiles[name] = data
        }
        guard let resources = Self.validate(manifest: manifest, files: rawFiles) else {
            try? fm.removeItem(at: folder)
            return nil
        }
        return resources
    }

    func store(manifestData: Data, files: [String: Data], for origin: URL) -> ClientResources? {
        guard let folder = directory(for: origin),
              let manifest = Self.parseManifest(manifestData),
              let resources = Self.validate(manifest: manifest, files: files) else {
            return nil
        }
        lock.lock()
        defer { lock.unlock() }
        let fm = FileManager.default
        let staging = root.appendingPathComponent(".tmp-" + UUID().uuidString, isDirectory: true)
        defer { try? fm.removeItem(at: staging) }
        do {
            try fm.createDirectory(at: root, withIntermediateDirectories: true)
            var rootDir = root
            var backupFlag = URLResourceValues()
            backupFlag.isExcludedFromBackup = true
            try? rootDir.setResourceValues(backupFlag)

            try fm.createDirectory(at: staging, withIntermediateDirectories: true)
            try manifestData.write(to: staging.appendingPathComponent("manifest.json"), options: .atomic)
            for name in ClientResources.requiredFiles {
                guard let bytes = files[name] else { return nil }
                try bytes.write(to: staging.appendingPathComponent(name), options: .atomic)
            }
            if fm.fileExists(atPath: folder.path) {
                try fm.removeItem(at: folder)
            }
            try fm.moveItem(at: staging, to: folder)
            return resources
        } catch {
            return nil
        }
    }

    private static func fetch(_ url: URL, origin: URL, maxBytes: Int, session: URLSession) async -> Data? {
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        guard let (data, response) = try? await session.data(for: request),
              let http = response as? HTTPURLResponse,
              http.statusCode == 200,
              let finalURL = http.url,
              SiteURL.allows(finalURL, origin: origin),
              data.count <= maxBytes else {
            return nil
        }
        return data
    }

    func sync(origin: URL, timeout: TimeInterval) async -> (resources: ClientResources, updated: Bool)? {
        guard SiteURL.allows(origin, origin: origin),
              let manifestURL = Self.endpoint("manifest.json", origin: origin) else { return nil }
        let existing = cached(for: origin)
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.httpCookieAcceptPolicy = .never
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = timeout
        config.timeoutIntervalForResource = max(timeout * 2, 15)
        let session = URLSession(configuration: config,
                                 delegate: SameOriginRedirectDelegate(origin: origin),
                                 delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }

        guard let manifestData = await Self.fetch(manifestURL, origin: origin,
                                                  maxBytes: Self.maxManifestBytes, session: session),
              let manifest = Self.parseManifest(manifestData) else {
            return existing.map { ($0, false) }
        }
        if let existing, existing.version == manifest.bundleSha256 {
            return (existing, false)
        }
        var downloaded = [String: Data]()
        for name in ClientResources.requiredFiles {
            guard let spec = manifest.files[name],
                  let fileURL = Self.endpoint(name, origin: origin, version: manifest.bundleSha256),
                  let bytes = await Self.fetch(fileURL, origin: origin, maxBytes: spec.bytes, session: session),
                  bytes.count == spec.bytes,
                  Self.sha256Hex(bytes) == spec.sha256 else {
                return existing.map { ($0, false) }
            }
            downloaded[name] = bytes
        }
        if let saved = store(manifestData: manifestData, files: downloaded, for: origin) {
            return (saved, existing?.version != saved.version)
        }
        return existing.map { ($0, false) }
    }
}
