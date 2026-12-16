import Foundation
import CoreGraphics
import ImageIO
import Vision
#if !RECEIPT_TEST
import WebKit
#endif

// No files, URLs or persistent state. Vision and ImageIO run off the UI thread.
enum ReceiptReader {
    static let maxBytes = 8 * 1024 * 1024

    struct Line: Encodable {
        let text: String
        let confidence: Float
        let x, y, w, h: CGFloat
    }
    struct Scan: Encodable {
        let width, height: Int
        let lines: [Line]
    }

    // Keep the second read independent from the full-page scale. A small
    // amount line gets a larger grayscale render in memory, never a file.
    private static func enlargedLine(_ part: CGImage) -> CGImage {
        let scale = min(4, 144 / CGFloat(part.height), 1400 / CGFloat(part.width))
        guard scale > 1 else { return part }
        let width = Int(CGFloat(part.width) * scale), height = Int(CGFloat(part.height) * scale)
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                      bytesPerRow: 0, space: CGColorSpaceCreateDeviceGray(),
                                      bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return part }
        let rect = CGRect(x: 0, y: 0, width: width, height: height)
        context.setFillColor(gray: 1, alpha: 1)
        context.fill(rect)
        context.interpolationQuality = .high
        context.draw(part, in: rect)
        return context.makeImage() ?? part
    }

    static func scan(_ data: Data, crop: CGRect? = nil) throws -> Scan? {
        guard data.count <= maxBytes,
              let source = CGImageSourceCreateWithData(data as CFData, nil),
              let type = CGImageSourceGetType(source) as String?,
              ["public.png", "public.jpeg", "org.webmproject.webp"].contains(type),
              let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = info[kCGImagePropertyPixelWidth] as? Int,
              let height = info[kCGImagePropertyPixelHeight] as? Int,
              (1...32000).contains(width), (1...32000).contains(height),
              width * height <= 32 * 1024 * 1024 else { return nil }

        // Apply EXIF orientation before measuring a region. Preserve the source
        // pixels of phone screenshots and bound the decode of stitched images.
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: min(4096, max(width, height))
        ]
        guard var image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        if let crop {
            let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
            guard bounds.contains(crop), crop.width >= 2, crop.height >= 2,
                  let part = image.cropping(to: crop.integral) else { return nil }
            image = enlargedLine(part)
        }

        let request = VNRecognizeTextRequest()
#if RECEIPT_TEST
        // Hosted macOS runners do not necessarily expose GPU acceleration.
        request.usesCPUOnly = true
#endif
        request.recognitionLevel = .accurate
        request.recognitionLanguages = crop == nil ? ["zh-Hans", "en-US"] : ["en-US", "zh-Hans"]
        request.usesLanguageCorrection = false
        request.minimumTextHeight = 0.006
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        let observations = request.results ?? []
        guard observations.count <= 300 else { return nil }
        let lines: [Line] = observations.compactMap { observation in
            guard let first = observation.topCandidates(1).first, !first.string.isEmpty else { return nil }
            let box = observation.boundingBox
            // Return top-left pixel coordinates so a retry targets the very
            // same line even for rotated photos and mixed font sizes.
            return Line(text: first.string, confidence: first.confidence,
                        x: box.minX * CGFloat(image.width), y: (1 - box.maxY) * CGFloat(image.height),
                        w: box.width * CGFloat(image.width), h: box.height * CGFloat(image.height))
        }
        guard lines.reduce(0, { $0 + $1.text.utf8.count }) <= 100_000 else { return nil }
        return Scan(width: image.width, height: image.height, lines: lines)
    }
}

#if !RECEIPT_TEST
@MainActor
final class ReceiptVision: NSObject, WKScriptMessageHandlerWithReply {
    static let name = "shenduReceiptVision"
    private let origin: URL
    private var busy = false

    init(origin: URL) { self.origin = origin }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard !busy, message.frameInfo.isMainFrame,
              let url = message.frameInfo.request.url, url.scheme == "https",
              SiteURL.allows(url, origin: origin),
              let body = message.body as? [String: Any],
              let image = body["image"] as? String, !image.isEmpty,
              image.utf8.count <= 4 * ((ReceiptReader.maxBytes + 2) / 3) else {
            replyHandler(nil, nil)
            return
        }
        var region: CGRect?
        if let raw = body["crop"] {
            guard let box = raw as? [Double], box.count == 4,
                  box.allSatisfy({ $0.isFinite && $0 >= 0 && $0 <= 4096 }) else {
                replyHandler(nil, nil)
                return
            }
            region = CGRect(x: box[0], y: box[1], width: box[2], height: box[3])
        }

        busy = true
        let reader = Task.detached(priority: .userInitiated) { [region] () -> Data? in
            autoreleasepool {
                guard let data = Data(base64Encoded: image),
                      let scan = try? ReceiptReader.scan(data, crop: region) else { return nil }
                return try? JSONEncoder().encode(scan)
            }
        }
        Task {
            let result = await reader.value
            busy = false
            replyHandler(result.flatMap { try? JSONSerialization.jsonObject(with: $0) }, nil)
        }
    }
}
#endif
