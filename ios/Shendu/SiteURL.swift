import Foundation

/// The server owns accounts, records and sessions. The client saves only an HTTPS origin.
enum SiteURL {
    static func parse(_ input: String) -> URL? {
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value.utf8.count <= 2048,
              value.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
              !value.contains("\\"), !value.hasPrefix("/") else { return nil }
        let address = value.contains("://") ? value : "https://" + value
        guard let url = URL(string: address) else { return nil }
        // Pasting a link from a review must never persist its ID, query or fragment.
        return origin(of: url)
    }

    private static func origin(of url: URL) -> URL? {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == "https", parts.user == nil, parts.password == nil,
              let host = parts.host?.lowercased(), !host.isEmpty,
              !host.hasPrefix("."), !host.contains(".."),
              !host.contains("%"), !host.contains("/"), !host.contains("\\"),
              host.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
              (1...65535).contains(parts.port ?? 443) else { return nil }
        var result = URLComponents()
        result.scheme = "https"
        result.host = host
        if let port = parts.port, port != 443 { result.port = port }
        result.path = "/"
        return result.url
    }

    static func allows(_ url: URL, origin: URL) -> Bool {
        let resource: URL
        if url.scheme?.lowercased() == "blob" {
            guard let inner = URL(string: String(url.absoluteString.dropFirst(5))) else { return false }
            resource = inner
        } else {
            resource = url
        }
        guard let site = Self.origin(of: origin), let target = Self.origin(of: resource) else { return false }
        return target == site
    }
}

struct Connection: Equatable {
    let origin: URL
    let smooth: Bool

    static func saved(in store: UserDefaults = .standard) -> Connection? {
        guard let value = store.string(forKey: "ShenduOrigin"),
              let origin = SiteURL.parse(value) else { return nil }
        return Connection(origin: origin, smooth: !store.bool(forKey: "ShenduFullEffects"))
    }

    func remember(in store: UserDefaults = .standard) {
        store.set(origin.absoluteString, forKey: "ShenduOrigin")
        store.set(!smooth, forKey: "ShenduFullEffects")
    }
}
