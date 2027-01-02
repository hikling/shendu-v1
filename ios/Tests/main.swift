import CryptoKit
import Foundation

let host = "journal.example.invalid"
let origin = URL(string: "https://\(host)/")!
precondition(SiteURL.parse(" JOURNAL.example.invalid \n") == origin)
precondition(SiteURL.parse("https://\(host):443/overview") == origin)
precondition(SiteURL.parse("https://\(host)/review/42?private=secret#today") == origin)
precondition(SiteURL.parse("\(host):8443")?.absoluteString == "https://\(host):8443/")
for value in ["", "http://localhost", "file:///\(host)", "//\(host)", "https://",
              "https://user@\(host)", "https://a:b@\(host)", "https://\(host):65536",
              "https://exa mple.invalid", "https://\(host)\\@other.invalid"] {
    precondition(SiteURL.parse(value) == nil, "Bad input should be rejected")
}

for path in ["https://\(host)/review/1", "HTTPS://\(host):443/", "blob:https://\(host)/abc"] {
    precondition(SiteURL.allows(URL(string: path)!, origin: origin))
}

for other in ["http://\(host)/", "https://\(host):4430/", "https://\(host).test/",
              "https://\(host)@other.invalid/", "https://user@\(host)", "file:///etc/",
              "blob:null/abc", "blob:https://other.invalid/abc", "blob:blob:https://\(host)/abc"] {
    precondition(!SiteURL.allows(URL(string: other)!, origin: origin))
}

let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
defer { try? FileManager.default.removeItem(at: folder) }
let blob = URLResponse(url: URL(string: "blob:https://\(host)/file")!, mimeType: "application/octet-stream",
                       expectedContentLength: 4, textEncodingName: nil)
for name in ["shendu-2026-12-15-9be013dd.shendu", "shendu-site-2026-12-15-f0aaabb9.shendu-site"] {
    let export = ExportFile(directory: folder, response: blob, suggestedFilename: name + ".bin")!
    precondition(export.url.lastPathComponent == name)
    precondition(!export.readyToShare)
    try Data().write(to: export.url)
    precondition(!export.readyToShare)
    try Data([1, 2, 3]).write(to: export.url)
    precondition(!export.readyToShare)
    try Data([1, 2, 3, 4]).write(to: export.url)
    precondition(export.readyToShare)
}
for code in [204, 206, 404] {
    let response = HTTPURLResponse(url: origin, statusCode: code, httpVersion: nil, headerFields: nil)!
    precondition(ExportFile(directory: folder, response: response, suggestedFilename: "export.shendu") == nil)
}
let encoded = HTTPURLResponse(url: origin, statusCode: 200, httpVersion: nil,
                              headerFields: ["Content-Encoding": "gzip", "Content-Length": "12"])!
let decoded = ExportFile(directory: folder, response: encoded, suggestedFilename: "shendu-document.pdf")!
try Data([1, 2, 3, 4]).write(to: decoded.url)
precondition(decoded.readyToShare)

let suite = "shendu-test-" + UUID().uuidString
let store = UserDefaults(suiteName: suite)!
defer { store.removePersistentDomain(forName: suite) }
precondition(Connection.saved(in: store) == nil)
store.set(origin.absoluteString, forKey: "ShenduOrigin")
precondition(Connection.saved(in: store)?.smooth == true)
let full = Connection(origin: origin, smooth: false)
full.remember(in: store)
precondition(Connection.saved(in: store) == full)
print("Origin, navigation, export and display preference checks passed.")

// No real keychain, account or network access in the macOS build fixture.
func checkDeviceCache(root: URL, preferences: UserDefaults, site: URL) throws {
    let owner = "fixture-account"
    func cookies(_ token: String, httpOnly: Bool = true) -> [HTTPCookie] {
        let attributes = httpOnly ? "; HttpOnly" : ""
        return HTTPCookie.cookies(withResponseHeaderFields: [
            "Set-Cookie": "shendu_session=\(token); Path=/; Max-Age=3600; Secure\(attributes)"
        ], for: site)
    }
    let packet = cookies("fixture-cookie")
    let a = CacheScope(origin: site, account: owner, cookies: packet)!
    let b = CacheScope(origin: site, account: "fixture-b", cookies: packet)!
    let changed = CacheScope(origin: site, account: owner, cookies: cookies("next-cookie"))!
    let port = CacheScope(origin: URL(string: "https://\(site.host!):8443/")!, account: owner, cookies: packet)!
    precondition(a != b && a != changed && a != port)
    precondition(CacheScope(origin: site, account: owner, cookies: []) == nil)
    precondition(CacheScope(origin: site, account: owner, cookies: packet + packet) == nil)
    precondition(CacheScope(origin: site, account: owner, cookies: packet, now: .distantFuture) == nil)
    precondition(CacheScope(origin: site, account: owner, cookies: cookies("js", httpOnly: false)) == nil)
    precondition(CacheScope(origin: URL(string: "https://other.invalid/")!, account: owner, cookies: packet) == nil)
    precondition(CacheRequest(["op": "get", "account": owner, "key": String(repeating: "X", count: 251)]) == nil)
    precondition(CacheRequest(["op": "put", "account": owner, "key": "empty"]) == nil)
    precondition(CacheRequest(["op": "limit", "account": owner, "limit": true] as [String: Any]) == nil)
    precondition(CacheRequest(["op": "stats"]) == nil)

    let key = SymmetricKey(size: .bits256)
    var stamp = Date()
    func fresh() -> DeviceCache {
        DeviceCache(root: root, settings: preferences, loadKey: { key }, now: {
            stamp.addTimeInterval(5)
            return stamp
        })
    }
    var cache = fresh()
    precondition(cache.limit == 500 * 1024 * 1024)
    let read = CacheRequest(["op": "get", "account": owner, "key": "image:../private"])!
    precondition(read.run(on: cache, owner: a, wifi: false) is NSNull)
    precondition(cache.open(a))
    let large = String(repeating: "X", count: 3 * 1024 * 1024)
    precondition(cache.put(read.id, value: large))
    precondition(cache.get(read.id) == large)
    precondition(cache.remove(read.id) && cache.bytes == 0 && cache.images == 0)
    let note = "fixture-only journal 中文"
    precondition(cache.put(read.id, value: note))
    let slot = cache.bytes
    precondition(cache.put(read.id, value: note) && cache.images == 1 && cache.bytes == slot)
    let directories = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
    precondition(directories.count == 1 && !directories[0].lastPathComponent.contains(owner))
    let entries = try FileManager.default.contentsOfDirectory(at: directories[0], includingPropertiesForKeys: nil)
    precondition(entries.count == 1 && !entries[0].lastPathComponent.contains("private"))
    let ciphertext = try Data(contentsOf: entries[0])
    precondition(ciphertext.range(of: Data(note.utf8)) == nil && ciphertext.count == slot)

    cache = fresh()
    precondition(cache.open(a) && cache.images == 1 && cache.bytes == slot)
    precondition(read.run(on: cache, owner: a, wifi: false) as? String == note)
    precondition(read.run(on: cache, owner: changed, wifi: false) is NSNull)
    let stats = CacheRequest(["op": "stats", "account": owner])!
    let info = stats.run(on: cache, owner: a, wifi: true) as! [String: Any]
    precondition(info["wifi"] as? Bool == true && info["images"] as? Int == 1 && info["bytes"] as? Int == slot)
    precondition(cache.put("ledger", value: note))
    let ledger = try FileManager.default.contentsOfDirectory(at: directories[0], includingPropertiesForKeys: nil)
        .first { $0.pathExtension == "data" }!
    try ciphertext.write(to: ledger)
    precondition(cache.get("ledger") == nil && cache.bytes == slot) // file substitution
    var tampered = ciphertext
    tampered[0] ^= 1
    try tampered.write(to: entries[0])
    precondition(cache.get(read.id) == nil && cache.images == 0 && cache.bytes == 0)

    precondition(cache.setLimit(slot * 2))
    precondition(cache.put("image:1", value: note) && cache.put("image:2", value: note))
    precondition(cache.get("image:1") == note && cache.has("image:2"))
    precondition(cache.put("image:3", value: note))
    precondition(cache.has("image:1") && !cache.has("image:2") && cache.has("image:3"))
    precondition(!cache.put("too big", value: large) && cache.bytes == slot * 2)
    precondition(cache.setLimit(slot) && cache.has("image:3") && cache.images == 1)
    cache = fresh()
    precondition(cache.limit == slot && cache.open(a) && cache.has("image:3"))
    precondition(cache.clear() && cache.scope == a && cache.images == 0)
    for other in [b, changed, port] {
        precondition(cache.put(read.id, value: note))
        precondition(cache.open(other) && cache.get(read.id) == nil)
        precondition(cache.open(a) && cache.get(read.id) == nil)
    }
    precondition(cache.put(read.id, value: note))
    try FileManager.default.removeItem(at: root) // iOS can discard Caches under pressure
    precondition(!cache.has(read.id) && cache.put(read.id, value: note))
    precondition(cache.logout() && cache.scope == nil && !FileManager.default.fileExists(atPath: root.path))
    let unavailable = DeviceCache(root: root, settings: preferences, loadKey: { nil })
    precondition(!unavailable.open(a) && !unavailable.put(read.id, value: note))
}

try checkDeviceCache(root: folder.appendingPathComponent("cache"), preferences: store, site: origin)
print("Encrypted cache checks passed: binding, relaunch, tampering, LRU and logout.")

func checkClientBundleStore(root: URL, site: URL) throws {
    let otherSite = URL(string: "https://other.example.invalid/")!
    precondition(ClientBundleStore.endpoint("manifest.json", origin: site)?.absoluteString ==
                 "https://journal.example.invalid/iphone-client/manifest.json")
    precondition(ClientBundleStore.endpoint("../secret", origin: site) == nil)
    precondition(ClientBundleStore.endpoint("a/b", origin: site) == nil)

    let files: [String: Data] = [
        "Client.js": Data((String(repeating: "/* padding */", count: 25) +
                           "style.id='shendu-client';document.documentElement.dataset.shenduClient='iphone';").utf8),
        "Fluid.js": Data("(() => { /* fluid */ })();\n".utf8),
        "GlassChrome.js": Data("(() => { /* glass */ })();\n".utf8),
        "Rules.json": Data("[{\"trigger\":{\"url-filter\":\"^https://[^/]+/desktop[.]js$\"},\"action\":{\"type\":\"block\"}}]".utf8),
        "Viewport.js": Data("(() => { /* viewport */ })();\n".utf8)
    ]
    var specs = [String: [String: Any]]()
    var summary = ""
    for name in ClientResources.requiredFiles {
        let data = files[name]!
        let digest = ClientBundleStore.sha256Hex(data)
        specs[name] = ["bytes": data.count, "sha256": digest]
        summary += "\(name):\(digest)\n"
    }
    let bundleHash = ClientBundleStore.sha256Hex(Data(summary.utf8))
    let manifestObj: [String: Any] = ["schema": 1, "bundleSha256": bundleHash, "files": specs]
    let manifestData = try JSONSerialization.data(withJSONObject: manifestObj)

    let bundleStore = ClientBundleStore(root: root)
    precondition(bundleStore.cached(for: site) == nil)
    guard let saved = bundleStore.store(manifestData: manifestData, files: files, for: site) else {
        fatalError("Expected valid client bundle to save")
    }
    precondition(saved.version == bundleHash)
    precondition(bundleStore.cached(for: site) == saved)
    precondition(bundleStore.cached(for: otherSite) == nil)

    // Reject tampered JS bytes and purge corrupted directory automatically.
    var badFiles = files
    badFiles["Client.js"] = Data((String(data: files["Client.js"]!, encoding: .utf8)! + " ").utf8)
    precondition(bundleStore.store(manifestData: manifestData, files: badFiles, for: otherSite) == nil)

    // Reject non-block content rules.
    let nonBlockRules = Data("[{\"trigger\":{\"url-filter\":\".*\"},\"action\":{\"type\":\"ignore-previous-rules\"}}]".utf8)
    var badRuleFiles = files
    badRuleFiles["Rules.json"] = nonBlockRules
    var badSpecs = specs
    let badRuleSha = ClientBundleStore.sha256Hex(nonBlockRules)
    badSpecs["Rules.json"] = ["bytes": nonBlockRules.count, "sha256": badRuleSha]
    let badSummary = ClientResources.requiredFiles.map { "\($0):\(badSpecs[$0]!["sha256"] as! String)\n" }.joined()
    let badManifest = try JSONSerialization.data(withJSONObject: [
        "schema": 1,
        "bundleSha256": ClientBundleStore.sha256Hex(Data(badSummary.utf8)),
        "files": badSpecs
    ])
    precondition(bundleStore.store(manifestData: badManifest, files: badRuleFiles, for: otherSite) == nil)

    // Corrupting a file on disk invalidates the cached bundle cleanly.
    let subdirs = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
    precondition(subdirs.count == 1)
    try Data("corrupted".utf8).write(to: subdirs[0].appendingPathComponent("Fluid.js"))
    precondition(bundleStore.cached(for: site) == nil)
    precondition(!FileManager.default.fileExists(atPath: subdirs[0].path))

    // Verify v2 single-stream SHENDUPK offline pack (scripts + illustrations).
    let sampleAsset = Data([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
                            0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
                            0x04, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04])
    let assetPath = "/assets/daily/journal.webp"
    let assetSha = ClientBundleStore.sha256Hex(sampleAsset)
    var payload = Data()
    var scriptList = [[String: Any]]()
    var packSummary = ""
    for name in ClientResources.requiredFiles {
        let raw = files[name]!
        let sha = ClientBundleStore.sha256Hex(raw)
        scriptList.append(["name": name, "offset": payload.count, "bytes": raw.count, "sha256": sha])
        payload.append(raw)
        packSummary += "script:\(name):\(sha)\n"
    }
    let assetList: [[String: Any]] = [[
        "path": assetPath,
        "mime": "image/webp",
        "offset": payload.count,
        "bytes": sampleAsset.count,
        "sha256": assetSha
    ]]
    payload.append(sampleAsset)
    packSummary += "asset:\(assetPath):\(assetSha)\n"
    let v2BundleHash = ClientBundleStore.sha256Hex(Data(packSummary.utf8))
    let headerData = try JSONSerialization.data(withJSONObject: [
        "schema": 2,
        "bundleSha256": v2BundleHash,
        "payloadBytes": payload.count,
        "scripts": scriptList,
        "assets": assetList
    ])
    var packData = Data("SHENDUPK".utf8)
    let hlen = UInt32(headerData.count)
    packData.append(contentsOf: [
        UInt8((hlen >> 24) & 0xff),
        UInt8((hlen >> 16) & 0xff),
        UInt8((hlen >> 8) & 0xff),
        UInt8(hlen & 0xff)
    ])
    packData.append(headerData)
    packData.append(payload)
    let packSha = ClientBundleStore.sha256Hex(packData)
    let versionData = try JSONSerialization.data(withJSONObject: [
        "schema": 2,
        "bundleSha256": v2BundleHash,
        "packFile": "bundle.pack",
        "packBytes": packData.count,
        "packSha256": packSha,
        "scriptCount": ClientResources.requiredFiles.count,
        "assetCount": 1
    ])
    guard let savedPack = bundleStore.storePack(versionData: versionData, packData: packData, for: site) else {
        fatalError("Expected valid v2 offline pack to save")
    }
    precondition(savedPack.version == v2BundleHash && savedPack.hasOfflineAssets)
    precondition(bundleStore.cached(for: site) == savedPack)
    guard let loadedAssets = bundleStore.loadOfflineAssets(for: site),
          loadedAssets[assetPath]?["mime"] == "image/webp",
          loadedAssets[assetPath]?["base64"] == sampleAsset.base64EncodedString() else {
        fatalError("Expected offline illustration to load from verified pack")
    }
    var tamperedPack = packData
    tamperedPack[tamperedPack.count - 1] ^= 0xff
    precondition(bundleStore.storePack(versionData: versionData, packData: tamperedPack, for: otherSite) == nil)
}

try checkClientBundleStore(root: folder.appendingPathComponent("client-bundles"), site: origin)
print("OTA client bundle cache checks passed: SHA-256 verification, origin isolation, rule safety and corruption recovery.")
