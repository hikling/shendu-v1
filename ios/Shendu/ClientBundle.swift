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
    let hasOfflineAssets: Bool

    init(version: String, client: String, rules: String, viewport: String,
         chrome: String, fluid: String, hasOfflineAssets: Bool = false) {
        self.version = version
        self.client = client
        self.rules = rules
        self.viewport = viewport
        self.chrome = chrome
        self.fluid = fluid
        self.hasOfflineAssets = hasOfflineAssets
    }

    var rulesIdentifier: String {
        let digest = ClientBundleStore.sha256Hex(Data(rules.utf8))
        return "ShenduClient-" + String(digest.prefix(16))
    }
}

struct ClientSyncProgress: Equatable, Sendable {
    enum Stage: Equatable, Sendable {
        case connecting
        case downloading(receivedBytes: Int64, totalBytes: Int64)
        case verifying
    }

    let stage: Stage
}

enum ClientSyncOutcome: Equatable, Sendable {
    case ready(resources: ClientResources, updated: Bool)
    case legacyServerWithoutEndpoint
    case failed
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

struct ClientBundleVersion: Codable, Equatable, Sendable {
    let schema: Int
    let bundleSha256: String
    let packFile: String
    let packBytes: Int
    let packSha256: String
    let scriptCount: Int
    let assetCount: Int
}

struct ClientPackHeader: Codable, Equatable, Sendable {
    struct ScriptEntry: Codable, Equatable, Sendable {
        let name: String
        let offset: Int
        let bytes: Int
        let sha256: String
    }

    struct AssetEntry: Codable, Equatable, Sendable {
        let path: String
        let mime: String
        let offset: Int
        let bytes: Int
        let sha256: String
    }

    let schema: Int
    let bundleSha256: String
    let payloadBytes: Int
    let scripts: [ScriptEntry]
    let assets: [AssetEntry]
}

private enum HTTPFetchResult: Sendable {
    case ok(Data)
    case notFound
    case failed
}

private final class StreamingFetchDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let origin: URL
    private let maxBytes: Int
    private let expectedBytes: Int
    private let onProgress: (@Sendable (Int64, Int64) -> Void)?
    private let continuation: CheckedContinuation<HTTPFetchResult, Never>

    private var buffer = Data()
    private var totalBytes: Int64 = 0
    private var lastReportedBytes: Int64 = 0
    private var terminalOutcome: HTTPFetchResult?
    private var completed = false

    init(origin: URL, maxBytes: Int, expectedBytes: Int = 0,
         onProgress: (@Sendable (Int64, Int64) -> Void)?,
         continuation: CheckedContinuation<HTTPFetchResult, Never>) {
        self.origin = origin
        self.maxBytes = maxBytes
        self.expectedBytes = expectedBytes
        self.onProgress = onProgress
        self.continuation = continuation
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        guard let url = request.url, SiteURL.allows(url, origin: origin) else {
            terminalOutcome = .failed
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask,
                    didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse,
              let finalURL = http.url,
              SiteURL.allows(finalURL, origin: origin) else {
            terminalOutcome = .failed
            completionHandler(.cancel)
            return
        }
        if http.statusCode == 404 {
            terminalOutcome = .notFound
            completionHandler(.cancel)
            return
        }
        guard http.statusCode == 200 else {
            terminalOutcome = .failed
            completionHandler(.cancel)
            return
        }
        let declared = response.expectedContentLength
        if declared > Int64(maxBytes) {
            terminalOutcome = .failed
            completionHandler(.cancel)
            return
        }
        let total = expectedBytes > 0 ? Int64(expectedBytes) : (declared > 0 ? declared : 0)
        totalBytes = total
        if total > 0, total <= Int64(maxBytes) {
            buffer.reserveCapacity(Int(total))
        }
        onProgress?(0, total)
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard terminalOutcome == nil else { return }
        if buffer.count + data.count > maxBytes {
            terminalOutcome = .failed
            dataTask.cancel()
            return
        }
        buffer.append(data)
        let received = Int64(buffer.count)
        if received - lastReportedBytes >= 32 * 1024 || (totalBytes > 0 && received >= totalBytes) {
            lastReportedBytes = received
            onProgress?(received, totalBytes)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard !completed else { return }
        completed = true
        if let terminalOutcome {
            continuation.resume(returning: terminalOutcome)
            return
        }
        if error == nil {
            let received = Int64(buffer.count)
            onProgress?(received, max(totalBytes, received))
            continuation.resume(returning: .ok(buffer))
        } else {
            continuation.resume(returning: .failed)
        }
    }
}

/// Pulls, verifies (SHA-256 + content invariants) and caches the full iPhone
/// offline pack (scripts + styles + all built-in illustrations) per HTTPS origin.
/// Once cached locally, everyday launches require zero blocking network checks.
final class ClientBundleStore: @unchecked Sendable {
    static let maxManifestBytes = 32 * 1024
    static let maxHeaderBytes = 256 * 1024
    static let maxClientBytes = 12 * 1024 * 1024
    static let maxHelperBytes = 512 * 1024
    static let maxAssetBytes = 4 * 1024 * 1024
    static let maxPackBytes = 32 * 1024 * 1024

    private let root: URL
    private let lock = NSLock()

    init(root: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ShenduClientBundle-v2", isDirectory: true)) {
        self.root = root
        let legacy = root.deletingLastPathComponent().appendingPathComponent("ShenduClientBundle-v1", isDirectory: true)
        if legacy.path != root.path, FileManager.default.fileExists(atPath: legacy.path) {
            DispatchQueue.global(qos: .utility).async {
                try? FileManager.default.removeItem(at: legacy)
            }
        }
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

    static func parseVersion(_ data: Data) -> ClientBundleVersion? {
        guard (2...maxManifestBytes).contains(data.count),
              let info = try? JSONDecoder().decode(ClientBundleVersion.self, from: data),
              info.schema == 2,
              info.packFile == "bundle.pack",
              isHex64(info.bundleSha256),
              isHex64(info.packSha256),
              (512...maxPackBytes).contains(info.packBytes),
              info.scriptCount == ClientResources.requiredFiles.count,
              (1...1024).contains(info.assetCount) else {
            return nil
        }
        return info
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

    private static func validateScripts(version: String,
                                        specs: [String: ClientBundleManifest.FileSpec],
                                        files: [String: Data],
                                        hasOfflineAssets: Bool) -> ClientResources? {
        guard Set(specs.keys) == Set(ClientResources.requiredFiles) else { return nil }
        var texts = [String: String]()
        for name in ClientResources.requiredFiles {
            let bounds = (name == "Client.js") ? (256...maxClientBytes) : (16...maxHelperBytes)
            guard let spec = specs[name],
                  bounds.contains(spec.bytes),
                  isHex64(spec.sha256),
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
        return ClientResources(version: version, client: client, rules: rulesText,
                               viewport: viewport, chrome: chrome, fluid: fluid,
                               hasOfflineAssets: hasOfflineAssets)
    }

    static func validate(manifest: ClientBundleManifest, files: [String: Data]) -> ClientResources? {
        validateScripts(version: manifest.bundleSha256, specs: manifest.files, files: files, hasOfflineAssets: false)
    }

    static func parsePack(version: ClientBundleVersion,
                          packData: Data) -> (resources: ClientResources,
                                              scripts: [String: Data],
                                              specs: [String: ClientBundleManifest.FileSpec],
                                              header: ClientPackHeader,
                                              payloadStart: Int)? {
        guard packData.count == version.packBytes,
              packData.count > 16,
              sha256Hex(packData) == version.packSha256 else {
            return nil
        }
        let base = packData.startIndex
        guard let magic = String(data: packData[base..<(base + 8)], encoding: .ascii),
              magic == "SHENDUPK" else {
            return nil
        }
        let b0 = Int(packData[base + 8])
        let b1 = Int(packData[base + 9])
        let b2 = Int(packData[base + 10])
        let b3 = Int(packData[base + 11])
        let headerLen = (b0 << 24) | (b1 << 16) | (b2 << 8) | b3
        guard (64...maxHeaderBytes).contains(headerLen) else { return nil }
        let payloadStart = 12 + headerLen
        guard payloadStart <= packData.count,
              let header = try? JSONDecoder().decode(ClientPackHeader.self,
                                                     from: packData[(base + 12)..<(base + payloadStart)]),
              header.schema == 2,
              header.bundleSha256 == version.bundleSha256,
              header.scripts.count == version.scriptCount,
              header.assets.count == version.assetCount,
              header.payloadBytes >= 0,
              payloadStart + header.payloadBytes == packData.count else {
            return nil
        }

        var expectedOffset = 0
        var summary = ""
        var scriptFiles = [String: Data]()
        var scriptSpecs = [String: ClientBundleManifest.FileSpec]()
        for entry in header.scripts {
            guard entry.offset == expectedOffset,
                  entry.bytes > 0,
                  payloadStart + entry.offset + entry.bytes <= packData.count,
                  isHex64(entry.sha256),
                  scriptFiles[entry.name] == nil else {
                return nil
            }
            let start = base + payloadStart + entry.offset
            let slice = Data(packData[start..<(start + entry.bytes)])
            guard sha256Hex(slice) == entry.sha256 else { return nil }
            scriptFiles[entry.name] = slice
            scriptSpecs[entry.name] = .init(bytes: entry.bytes, sha256: entry.sha256)
            expectedOffset += entry.bytes
            summary += "script:\(entry.name):\(entry.sha256)\n"
        }

        var seenAssets = Set<String>()
        for asset in header.assets {
            guard asset.path.hasPrefix("/assets/"),
                  !asset.path.contains(".."),
                  !asset.path.contains("\\"),
                  !asset.path.contains("//"),
                  (asset.mime == "image/webp" || asset.mime == "image/svg+xml"),
                  (16...maxAssetBytes).contains(asset.bytes),
                  isHex64(asset.sha256),
                  seenAssets.insert(asset.path).inserted,
                  asset.offset == expectedOffset,
                  payloadStart + asset.offset + asset.bytes <= packData.count else {
                return nil
            }
            let start = base + payloadStart + asset.offset
            let slice = packData[start..<(start + asset.bytes)]
            guard sha256Hex(Data(slice)) == asset.sha256 else { return nil }
            expectedOffset += asset.bytes
            summary += "asset:\(asset.path):\(asset.sha256)\n"
        }

        guard expectedOffset == header.payloadBytes,
              sha256Hex(Data(summary.utf8)) == version.bundleSha256,
              let resources = validateScripts(version: version.bundleSha256,
                                              specs: scriptSpecs,
                                              files: scriptFiles,
                                              hasOfflineAssets: true) else {
            return nil
        }
        return (resources, scriptFiles, scriptSpecs, header, payloadStart)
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

        // Prefer v2 full offline pack when present.
        let versionURL = folder.appendingPathComponent("version.json")
        if fm.fileExists(atPath: versionURL.path) {
            let specsURL = folder.appendingPathComponent("scripts.json")
            let packURL = folder.appendingPathComponent("bundle.pack")
            guard let versionData = try? Data(contentsOf: versionURL),
                  let version = Self.parseVersion(versionData),
                  let specsData = try? Data(contentsOf: specsURL),
                  let specs = try? JSONDecoder().decode([String: ClientBundleManifest.FileSpec].self, from: specsData),
                  let packAttrs = try? fm.attributesOfItem(atPath: packURL.path),
                  (packAttrs[.size] as? NSNumber)?.intValue == version.packBytes else {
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
            guard let resources = Self.validateScripts(version: version.bundleSha256,
                                                       specs: specs,
                                                       files: rawFiles,
                                                       hasOfflineAssets: true) else {
                try? fm.removeItem(at: folder)
                return nil
            }
            return resources
        }

        // Legacy v1 manifest fallback.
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

    func loadOfflineAssets(for origin: URL) -> [String: [String: String]]? {
        guard let folder = directory(for: origin) else { return nil }
        let versionData: Data
        let packData: Data
        lock.lock()
        do {
            versionData = try Data(contentsOf: folder.appendingPathComponent("version.json"))
            packData = try Data(contentsOf: folder.appendingPathComponent("bundle.pack"))
        } catch {
            lock.unlock()
            return nil
        }
        lock.unlock()

        guard let version = Self.parseVersion(versionData),
              packData.count == version.packBytes,
              Self.sha256Hex(packData) == version.packSha256 else {
            return nil
        }
        let base = packData.startIndex
        let headerLen = (Int(packData[base + 8]) << 24) | (Int(packData[base + 9]) << 16)
            | (Int(packData[base + 10]) << 8) | Int(packData[base + 11])
        let payloadStart = 12 + headerLen
        guard (64...Self.maxHeaderBytes).contains(headerLen),
              payloadStart <= packData.count,
              let header = try? JSONDecoder().decode(ClientPackHeader.self,
                                                     from: packData[(base + 12)..<(base + payloadStart)]),
              payloadStart + header.payloadBytes == packData.count else {
            return nil
        }
        var out = [String: [String: String]](minimumCapacity: header.assets.count)
        for asset in header.assets {
            guard asset.offset >= 0, asset.bytes > 0,
                  payloadStart + asset.offset + asset.bytes <= packData.count else {
                return nil
            }
            let start = base + payloadStart + asset.offset
            let slice = packData[start..<(start + asset.bytes)]
            out[asset.path] = [
                "mime": asset.mime,
                "base64": Data(slice).base64EncodedString()
            ]
        }
        return out
    }

    private func commitStaging(_ writeFiles: (URL) throws -> Void, to folder: URL) -> Bool {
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
            try writeFiles(staging)
            if fm.fileExists(atPath: folder.path) {
                try fm.removeItem(at: folder)
            }
            try fm.moveItem(at: staging, to: folder)
            return true
        } catch {
            return false
        }
    }

    func storePack(versionData: Data, packData: Data, for origin: URL) -> ClientResources? {
        guard let folder = directory(for: origin),
              let version = Self.parseVersion(versionData),
              let parsed = Self.parsePack(version: version, packData: packData),
              let specsData = try? JSONEncoder().encode(parsed.specs) else {
            return nil
        }
        let ok = commitStaging({ staging in
            try versionData.write(to: staging.appendingPathComponent("version.json"), options: .atomic)
            try specsData.write(to: staging.appendingPathComponent("scripts.json"), options: .atomic)
            try packData.write(to: staging.appendingPathComponent("bundle.pack"), options: .atomic)
            for name in ClientResources.requiredFiles {
                guard let bytes = parsed.scripts[name] else { throw CocoaError(.fileWriteUnknown) }
                try bytes.write(to: staging.appendingPathComponent(name), options: .atomic)
            }
        }, to: folder)
        return ok ? parsed.resources : nil
    }

    func store(manifestData: Data, files: [String: Data], for origin: URL) -> ClientResources? {
        guard let folder = directory(for: origin),
              let manifest = Self.parseManifest(manifestData),
              let resources = Self.validate(manifest: manifest, files: files) else {
            return nil
        }
        let ok = commitStaging({ staging in
            try manifestData.write(to: staging.appendingPathComponent("manifest.json"), options: .atomic)
            for name in ClientResources.requiredFiles {
                guard let bytes = files[name] else { throw CocoaError(.fileWriteUnknown) }
                try bytes.write(to: staging.appendingPathComponent(name), options: .atomic)
            }
        }, to: folder)
        return ok ? resources : nil
    }

    private static func fetch(_ url: URL, origin: URL, maxBytes: Int,
                              expectedBytes: Int = 0, timeout: TimeInterval,
                              onProgress: (@Sendable (Int64, Int64) -> Void)? = nil) async -> HTTPFetchResult {
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.httpCookieAcceptPolicy = .never
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = timeout
        config.timeoutIntervalForResource = max(timeout * 3, 45)

        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        queue.qualityOfService = .userInitiated

        var sessionBox: URLSession?
        let result = await withCheckedContinuation { (continuation: CheckedContinuation<HTTPFetchResult, Never>) in
            let delegate = StreamingFetchDelegate(
                origin: origin,
                maxBytes: maxBytes,
                expectedBytes: expectedBytes,
                onProgress: onProgress,
                continuation: continuation
            )
            let session = URLSession(configuration: config, delegate: delegate, delegateQueue: queue)
            sessionBox = session
            var request = URLRequest(url: url)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            session.dataTask(with: request).resume()
        }
        sessionBox?.finishTasksAndInvalidate()
        return result
    }

    func checkRemoteVersion(origin: URL, timeout: TimeInterval = 5.0) async -> String? {
        guard SiteURL.allows(origin, origin: origin),
              let versionURL = Self.endpoint("version.json", origin: origin) else { return nil }
        switch await Self.fetch(versionURL, origin: origin, maxBytes: Self.maxManifestBytes, timeout: timeout) {
        case .ok(let data):
            return Self.parseVersion(data)?.bundleSha256
        case .notFound:
            guard let manifestURL = Self.endpoint("manifest.json", origin: origin) else { return nil }
            if case .ok(let data) = await Self.fetch(manifestURL, origin: origin,
                                                     maxBytes: Self.maxManifestBytes, timeout: timeout) {
                return Self.parseManifest(data)?.bundleSha256
            }
            return nil
        case .failed:
            return nil
        }
    }

    func sync(origin: URL,
              timeout: TimeInterval,
              force: Bool = false,
              onProgress: (@Sendable (ClientSyncProgress) -> Void)? = nil) async -> ClientSyncOutcome {
        guard SiteURL.allows(origin, origin: origin),
              let versionURL = Self.endpoint("version.json", origin: origin) else {
            return .failed
        }
        let existing = cached(for: origin)
        onProgress?(.init(stage: .connecting))

        switch await Self.fetch(versionURL, origin: origin, maxBytes: Self.maxManifestBytes, timeout: timeout) {
        case .ok(let versionData):
            guard let version = Self.parseVersion(versionData),
                  let packURL = Self.endpoint(version.packFile, origin: origin, version: version.packSha256) else {
                return existing.map { .ready(resources: $0, updated: false) } ?? .failed
            }
            if !force, let existing, existing.hasOfflineAssets, existing.version == version.bundleSha256 {
                return .ready(resources: existing, updated: false)
            }
            onProgress?(.init(stage: .downloading(receivedBytes: 0, totalBytes: Int64(version.packBytes))))
            let packFetch = await Self.fetch(
                packURL,
                origin: origin,
                maxBytes: version.packBytes,
                expectedBytes: version.packBytes,
                timeout: max(timeout, 20.0),
                onProgress: { received, total in
                    onProgress?(.init(stage: .downloading(receivedBytes: received, totalBytes: total)))
                }
            )
            guard case .ok(let packData) = packFetch else {
                if !force, let existing { return .ready(resources: existing, updated: false) }
                return .failed
            }
            onProgress?(.init(stage: .verifying))
            let saved = await Task.detached(priority: .userInitiated) { [self] in
                self.storePack(versionData: versionData, packData: packData, for: origin)
            }.value
            if let saved {
                return .ready(resources: saved, updated: existing?.version != saved.version || ! (existing?.hasOfflineAssets ?? false))
            }
            if !force, let existing { return .ready(resources: existing, updated: false) }
            return .failed

        case .notFound:
            // Graceful fallback to v1 manifest.json on servers running 1.2.0,
            // or embedded carrier resources on pre-1.2.0 servers.
            guard let manifestURL = Self.endpoint("manifest.json", origin: origin) else {
                return .legacyServerWithoutEndpoint
            }
            switch await Self.fetch(manifestURL, origin: origin, maxBytes: Self.maxManifestBytes, timeout: timeout) {
            case .notFound:
                return .legacyServerWithoutEndpoint
            case .failed:
                if !force, let existing { return .ready(resources: existing, updated: false) }
                return .failed
            case .ok(let manifestData):
                guard let manifest = Self.parseManifest(manifestData) else {
                    if !force, let existing { return .ready(resources: existing, updated: false) }
                    return .failed
                }
                if !force, let existing, existing.version == manifest.bundleSha256 {
                    return .ready(resources: existing, updated: false)
                }
                let totalBytes = Int64(ClientResources.requiredFiles.compactMap { manifest.files[$0]?.bytes }.reduce(0, +))
                var completedBytes: Int64 = 0
                onProgress?(.init(stage: .downloading(receivedBytes: 0, totalBytes: totalBytes)))
                var downloaded = [String: Data]()
                for name in ClientResources.requiredFiles {
                    guard let spec = manifest.files[name],
                          let fileURL = Self.endpoint(name, origin: origin, version: manifest.bundleSha256),
                          case .ok(let bytes) = await Self.fetch(fileURL, origin: origin, maxBytes: spec.bytes, timeout: timeout),
                          bytes.count == spec.bytes,
                          Self.sha256Hex(bytes) == spec.sha256 else {
                        if !force, let existing { return .ready(resources: existing, updated: false) }
                        return .failed
                    }
                    downloaded[name] = bytes
                    completedBytes += Int64(bytes.count)
                    onProgress?(.init(stage: .downloading(receivedBytes: completedBytes, totalBytes: totalBytes)))
                }
                onProgress?(.init(stage: .verifying))
                if let saved = store(manifestData: manifestData, files: downloaded, for: origin) {
                    return .ready(resources: saved, updated: existing?.version != saved.version)
                }
                if !force, let existing { return .ready(resources: existing, updated: false) }
                return .failed
            }

        case .failed:
            if !force, let existing { return .ready(resources: existing, updated: false) }
            return .failed
        }
    }
}
