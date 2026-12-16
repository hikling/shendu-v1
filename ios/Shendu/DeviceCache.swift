import CryptoKit
import Foundation
import Security

/// This is a local partition, not proof of server authorization. The client
/// opens it only after an authenticated response and invalidates it on 401.
struct CacheScope: Equatable {
    let account: String
    let digest: Data

    init?(origin: URL, account: String, cookies: [HTTPCookie], now: Date = Date()) {
        guard origin.scheme == "https", let host = origin.host?.lowercased(),
              (1...250).contains(account.utf8.count), !account.contains("\0") else { return nil }
        let matches = cookies.filter {
            $0.name == "shendu_session" && $0.domain.lowercased() == host && $0.path == "/"
        }
        guard matches.count == 1, let cookie = matches.first, cookie.isHTTPOnly,
              !cookie.value.isEmpty, (cookie.expiresDate ?? .distantFuture) > now else { return nil }
        self.account = account
        digest = Data(SHA256.hash(data: Data("\(origin.absoluteString)\0\(account)\0\(cookie.value)".utf8)))
    }
}

/// The bridge accepts no paths or credentials. The page supplies opaque
/// identifiers; even a key containing a slash is hashed before filesystem use.
struct CacheRequest {
    enum Op: String { case open, has, get, put, remove, clear, logout, limit, stats }
    let op: Op
    let account: String
    let id: String
    let value: String
    let limit: Int
    var miss: Any {
        if op == .get { return NSNull() }
        return false
    }

    init?(_ body: Any) {
        guard let fields = body as? [String: Any],
              let name = fields["op"] as? String, let op = Op(rawValue: name) else { return nil }
        self.op = op
        account = fields["account"] as? String ?? ""
        id = fields["key"] as? String ?? ""
        value = fields["value"] as? String ?? ""
        limit = fields["limit"] as? Int ?? 0
        guard (!account.isEmpty || op == .logout), account.utf8.count <= 250, !account.contains("\0"),
              id.utf8.count <= 250, value.utf8.count <= DeviceCache.maxValue else { return nil }
        if [Op.get, .put, .remove, .has].contains(op) && id.isEmpty { return nil }
        if op == .put && !(fields["value"] is String) { return nil }
        if op == .limit {
            guard let number = fields["limit"] as? NSNumber,
                  CFGetTypeID(number) != CFBooleanGetTypeID(), (1...DeviceCache.maxLimit).contains(limit)
            else { return nil }
        }
    }

    func run(on cache: DeviceCache, owner: CacheScope, wifi: Bool) -> Any {
        guard owner.account == account else { return miss }
        if op == .open { return cache.open(owner) }
        guard cache.scope == owner else { return miss }
        switch op {
        case .get:
            if let stored = cache.get(id) { return stored }
            return miss
        case .has: return cache.has(id)
        case .put: return cache.put(id, value: value)
        case .remove: return cache.remove(id)
        case .clear: return cache.clear()
        case .limit: return cache.setLimit(limit)
        case .stats:
            return ["bytes": cache.bytes, "limit": cache.limit, "images": cache.images, "wifi": wifi] as [String: Any]
        case .open, .logout: return false
        }
    }
}

enum DeviceCacheKey {
    static func load() -> SymmetricKey? {
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "app.shendu") + ".cache",
            kSecAttrAccount as String: "device-v1"
        ]
        var query = item
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        switch SecItemCopyMatching(query as CFDictionary, &result) {
        case errSecSuccess:
            guard let data = result as? Data, data.count == 32 else { return nil }
            return SymmetricKey(data: data)
        case errSecItemNotFound:
            let key = SymmetricKey(size: .bits256)
            var attributes = item
            attributes[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            attributes[kSecValueData as String] = key.withUnsafeBytes { Data($0) }
            return SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess ? key : nil
        default:
            // A locked or inaccessible keychain must not silently replace a key.
            return nil
        }
    }
}

/// Confined to CacheBridge's serial worker. Only encrypted files are durable.
/// The disposable LRU index can be rebuilt from the cache directory on launch.
final class DeviceCache {
    static let defaultLimit = 500 * 1024 * 1024
    static let maxLimit = 5 * 1024 * 1024 * 1024
    static let maxValue = 8 * 1024 * 1024
    private static let limitKey = "ShenduCacheByteLimit"
    private struct Entry {
        let bytes: Int
        var lastUse: Date
    }
    private let files = FileManager.default
    private let root: URL
    private let settings: UserDefaults
    private let loadKey: () -> SymmetricKey?
    private let now: () -> Date
    private var index = [String: Entry]()
    private var folder: URL?
    private var key: SymmetricKey?
    private(set) var scope: CacheScope?
    private(set) var limit: Int
    private(set) var bytes = 0
    private(set) var images = 0

    init(root: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ShenduPrivate-v1", isDirectory: true),
         settings: UserDefaults = .standard, loadKey: @escaping () -> SymmetricKey? = DeviceCacheKey.load,
         now: @escaping () -> Date = Date.init) {
        self.root = root
        self.settings = settings
        self.loadKey = loadKey
        self.now = now
        let saved = settings.integer(forKey: Self.limitKey)
        limit = (1...Self.maxLimit).contains(saved) ? saved : Self.defaultLimit
    }

    private func resetIndex() {
        index.removeAll()
        bytes = 0
        images = 0
    }

    private func forget() {
        scope = nil
        key = nil
        folder = nil
        resetIndex()
    }

    func open(_ owner: CacheScope) -> Bool {
        if owner == scope, let folder, files.fileExists(atPath: folder.path) { return true }
        forget()
        let name = owner.digest.map { String(format: "%02x", $0) }.joined()
        let directory = root.appendingPathComponent(name, isDirectory: true)
        do {
            try files.createDirectory(at: directory, withIntermediateDirectories: true)
            for other in try files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
                where other.lastPathComponent != name {
                try files.removeItem(at: other)
            }
            guard let deviceKey = loadKey() else { return false }
            key = HKDF<SHA256>.deriveKey(inputKeyMaterial: deviceKey, salt: owner.digest,
                                         info: Data("ShenduPrivate-v1".utf8), outputByteCount: 32)
            folder = directory
            let fields: Set<URLResourceKey> = [.isRegularFileKey, .fileSizeKey, .contentModificationDateKey]
            for url in try files.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(fields)) {
                let values = try url.resourceValues(forKeys: fields)
                guard values.isRegularFile == true, ["img", "data"].contains(url.pathExtension),
                      let size = values.fileSize, (28...(Self.maxValue + 28)).contains(size) else {
                    try files.removeItem(at: url)
                    continue
                }
                record(url.lastPathComponent, bytes: size, date: values.contentModificationDate ?? .distantPast)
            }
            try trim()
            scope = owner
            return true
        } catch {
            forget()
            return false
        }
    }

    private func filename(_ id: String) -> String {
        let digest = SHA256.hash(data: Data(id.utf8)).map { String(format: "%02x", $0) }.joined()
        return digest + (id.hasPrefix("image:") ? ".img" : ".data")
    }

    private func record(_ name: String, bytes size: Int, date: Date) {
        let old = index.updateValue(Entry(bytes: size, lastUse: date), forKey: name)
        bytes += size - (old?.bytes ?? 0)
        if old == nil && name.hasSuffix(".img") { images += 1 }
    }

    private func discard(_ name: String) throws {
        guard let folder else { return }
        let url = folder.appendingPathComponent(name)
        if files.fileExists(atPath: url.path) { try files.removeItem(at: url) }
        if let entry = index.removeValue(forKey: name) {
            bytes -= entry.bytes
            if name.hasSuffix(".img") { images -= 1 }
        }
    }

    private func trim() throws {
        // Bound metadata too, including the case of many tiny query results.
        guard bytes > limit || index.count > 20_000 else { return }
        for (name, _) in index.sorted(by: { $0.value.lastUse < $1.value.lastUse }) {
            try discard(name)
            if bytes <= limit && index.count <= 20_000 { break }
        }
    }

    func setLimit(_ value: Int) -> Bool {
        guard (1...Self.maxLimit).contains(value) else { return false }
        let previous = limit
        limit = value
        do { try trim() } catch { limit = previous; return false }
        settings.set(limit, forKey: Self.limitKey)
        return true
    }

    func has(_ id: String) -> Bool {
        guard let folder else { return false }
        let name = filename(id)
        guard let entry = index[name] else { return false }
        let url = folder.appendingPathComponent(name)
        let attributes = try? url.resourceValues(forKeys: [.fileSizeKey])
        guard attributes?.fileSize == entry.bytes else {
            try? discard(name)
            return false
        }
        return true
    }

    func get(_ id: String) -> String? {
        guard let folder, let key else { return nil }
        let name = filename(id)
        guard let entry = index[name] else { return nil }
        let url = folder.appendingPathComponent(name)
        guard let file = try? FileHandle(forReadingFrom: url) else {
            if !files.fileExists(atPath: url.path) { try? discard(name) }
            return nil
        }
        defer { try? file.close() }
        guard let data = try? file.read(upToCount: entry.bytes + 1), data.count == entry.bytes,
              let box = try? AES.GCM.SealedBox(combined: data),
              let plain = try? AES.GCM.open(box, using: key, authenticating: Data(id.utf8)),
              let value = String(data: plain, encoding: .utf8) else {
            try? discard(name)
            return nil
        }
        let date = now()
        index[name]?.lastUse = date
        try? files.setAttributes([.modificationDate: date], ofItemAtPath: url.path)
        return value
    }

    func put(_ id: String, value: String) -> Bool {
        guard let folder, let key, value.utf8.count <= Self.maxValue else { return false }
        let name = filename(id)
        let url = folder.appendingPathComponent(name)
        do {
            if !files.fileExists(atPath: folder.path) {
                resetIndex()
                try files.createDirectory(at: folder, withIntermediateDirectories: true)
            }
            let box = try AES.GCM.seal(Data(value.utf8), using: key, authenticating: Data(id.utf8))
            guard let data = box.combined, data.count <= limit else { return false }
            #if os(iOS)
            try data.write(to: url, options: [.atomic, .completeFileProtection])
            #else
            try data.write(to: url, options: .atomic)
            #endif
            record(name, bytes: data.count, date: now())
            try trim()
            return index[name] != nil
        } catch {
            return false
        }
    }

    func remove(_ id: String) -> Bool {
        do { try discard(filename(id)); return true } catch { return false }
    }

    func clear() -> Bool {
        guard let owner = scope else { return false }
        return logout() && open(owner)
    }

    @discardableResult
    func logout() -> Bool {
        forget()
        do {
            if files.fileExists(atPath: root.path) { try files.removeItem(at: root) }
            return true
        } catch {
            return false
        }
    }
}
