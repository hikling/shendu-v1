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
