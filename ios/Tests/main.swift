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
