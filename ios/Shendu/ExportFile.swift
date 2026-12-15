import Foundation

/// A destination owned by one WebKit download. Check the bytes on disk just
/// before sharing, including when the app returns from the background.
struct ExportFile {
    let url: URL
    private let expectedBytes: Int64?

    init?(directory: URL, response: URLResponse, suggestedFilename: String) {
        let http = response as? HTTPURLResponse
        if let status = http?.statusCode, status != 200 {
            // A WebKit blob can have no HTTP status. A partial response is never a backup.
            guard status == 0, response.url?.scheme == "blob" else { return nil }
        }
        let encoding = http?.value(forHTTPHeaderField: "Content-Encoding")?.lowercased() ?? "identity"
        // For compressed responses Content-Length describes the encoded stream.
        expectedBytes = encoding == "identity" && response.expectedContentLength > 0
            ? response.expectedContentLength : nil
        url = directory.appendingPathComponent(Self.filename(suggestedFilename))
    }

    var readyToShare: Bool {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              (attributes[.type] as? FileAttributeType) == .typeRegular,
              let size = attributes[.size] as? NSNumber, size.int64Value > 0 else { return false }
        guard let expectedBytes else { return true }
        return size.int64Value == expectedBytes
    }

    private static func filename(_ suggested: String) -> String {
        // Keep the site's backup names and strip any extra .bin added for octet-stream.
        let pattern = #"\Ashendu-[a-z0-9-]{1,64}\.shendu(?:-site)?(?=(?:\.bin)?\z)"#
        if let range = suggested.range(of: pattern, options: .regularExpression) {
            return String(suggested[range])
        }
        let ext = (suggested as NSString).pathExtension.lowercased()
        let allowed = ["shendu", "shendu-site", "png", "jpg", "jpeg", "webp", "pdf"]
        return "shendu-\(UUID().uuidString.prefix(8)).\(allowed.contains(ext) ? ext : "bin")"
    }
}
