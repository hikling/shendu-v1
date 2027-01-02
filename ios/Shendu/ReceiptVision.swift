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

    struct Options: Sendable {
        var invertThreshold: Int = 155
        var pad: Int = 16
        var minTextHeight: Float = 0.006
    }

    // Keep the second read independent from the full-page scale. A small or
    // dark/colored amount line gets a clean padded dark-on-light grayscale render
    // in memory, never a file.
    private static func enlargedLine(_ part: CGImage, options: Options) -> CGImage {
        let scale = max(1, min(4, 144 / CGFloat(part.height), 1400 / CGFloat(part.width)))
        let innerW = max(1, Int(CGFloat(part.width) * scale))
        let innerH = max(1, Int(CGFloat(part.height) * scale))
        let pad = options.pad
        let width = innerW + pad * 2, height = innerH + pad * 2
        var pixels = [UInt8](repeating: 255, count: width * height)
        guard let context = CGContext(data: &pixels, width: width, height: height, bitsPerComponent: 8,
                                      bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(),
                                      bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return part }
        context.setFillColor(gray: 1, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.interpolationQuality = .high
        context.draw(part, in: CGRect(x: pad, y: pad, width: innerW, height: innerH))
        // Sample the perimeter and intensity histogram of the drawn crop, then
        // stretch contrast to crisp dark ink on a pure white background (auto-
        // inverting dark-mode or colored headers such as Alipay blue).
        var borderSum = 0, borderCount = 0
        for x in pad..<(pad + innerW) {
            borderSum += Int(pixels[pad * width + x]) + Int(pixels[(pad + innerH - 1) * width + x])
            borderCount += 2
        }
        for y in pad..<(pad + innerH) {
            borderSum += Int(pixels[y * width + pad]) + Int(pixels[y * width + pad + innerW - 1])
            borderCount += 2
        }
        var histogram = [Int](repeating: 0, count: 256)
        let innerCount = innerW * innerH
        for y in pad..<(pad + innerH) {
            let row = y * width
            for x in pad..<(pad + innerW) {
                histogram[Int(pixels[row + x])] += 1
            }
        }
        func percentile(_ fraction: Double) -> Int {
            let threshold = max(1, Int(Double(innerCount) * fraction))
            var total = 0
            for level in 0..<256 {
                total += histogram[level]
                if total >= threshold { return level }
            }
            return 255
        }
        let low = percentile(0.02)
        let high = percentile(0.98)
        let median = percentile(0.50)
        let invert = borderCount > 0 ? (borderSum / borderCount < options.invertThreshold) : (median - low < high - median)
        if high - low >= 8 {
            let span = Double(high - low)
            for y in pad..<(pad + innerH) {
                let row = y * width
                for x in pad..<(pad + innerW) {
                    let stretched = max(0.0, min(255.0, Double(Int(pixels[row + x]) - low) * 255.0 / span))
                    pixels[row + x] = UInt8((invert ? 255.0 - stretched : stretched).rounded())
                }
            }
        } else if invert {
            for y in pad..<(pad + innerH) {
                let row = y * width
                for x in pad..<(pad + innerW) {
                    pixels[row + x] = 255 &- pixels[row + x]
                }
            }
        }
        return context.makeImage() ?? part
    }

    static func scan(_ data: Data, crop: CGRect? = nil, options: Options = Options()) throws -> Scan? {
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
        let thumbOptions: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: min(4096, max(width, height))
        ]
        guard var image = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOptions as CFDictionary) else { return nil }
        if let crop {
            let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
            guard bounds.contains(crop), crop.width >= 2, crop.height >= 2,
                  let part = image.cropping(to: crop.integral) else { return nil }
            image = enlargedLine(part, options: options)
        }

        let request = VNRecognizeTextRequest()
#if RECEIPT_TEST
        // Hosted macOS runners do not necessarily expose GPU acceleration.
        request.usesCPUOnly = true
#endif
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["zh-Hans", "en-US"]
        request.usesLanguageCorrection = false
        request.minimumTextHeight = options.minTextHeight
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

        var scanOptions = ReceiptReader.Options()
        if let threshold = body["invertThreshold"] as? Int, (80...220).contains(threshold) {
            scanOptions.invertThreshold = threshold
        }
        if let pad = body["pad"] as? Int, (4...48).contains(pad) {
            scanOptions.pad = pad
        }
        if let minHeight = body["minTextHeight"] as? Double, minHeight.isFinite, (0.002...0.05).contains(minHeight) {
            scanOptions.minTextHeight = Float(minHeight)
        }

        busy = true
        let reader = Task.detached(priority: .userInitiated) { [region, scanOptions] () -> Data? in
            autoreleasepool {
                guard let data = Data(base64Encoded: image),
                      let scan = try? ReceiptReader.scan(data, crop: region, options: scanOptions) else { return nil }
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
