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
