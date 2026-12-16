#if RECEIPT_TEST
import AppKit

// Synthetic receipts only. Feed the PNG bytes into the production reader and
// pipe its unmodified observations to the JavaScript amount selector.
@main
struct ReceiptVisionFixture {
    struct Sample: Encodable {
        let full: ReceiptReader.Scan
        let detail: ReceiptReader.Scan?
    }

    @MainActor
    static func screenshot(dark: Bool) -> Data {
        let width = 960, height = 1720
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let context = NSGraphicsContext(bitmapImageRep: bitmap)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        defer { NSGraphicsContext.restoreGraphicsState() }
        let background = dark ? NSColor.black : NSColor.white
        let foreground = dark ? NSColor.white : NSColor.black
        context.cgContext.setFillColor(background.cgColor)
        context.cgContext.fill(CGRect(x: 0, y: 0, width: width, height: height))
        func draw(_ value: String, x: CGFloat, y: CGFloat, size: CGFloat) {
            let attributes: [NSAttributedString.Key: Any] = [
                .font: NSFont.systemFont(ofSize: size, weight: size > 60 ? .semibold : .regular),
                .foregroundColor: foreground
            ]
            (value as NSString).draw(at: NSPoint(x: x, y: CGFloat(height)-y-size), withAttributes: attributes)
        }

        draw("交易详情", x: 375, y: 105, size: 48)
        draw("支付成功", x: 370, y: 260, size: 52)
        if dark {
            draw("-68.20", x: 295, y: 415, size: 116)
        } else {
            draw("实付金额", x: 80, y: 420, size: 58)
            draw("23.50", x: 610, y: 405, size: 88)
            draw("订单金额", x: 80, y: 625, size: 44)
            draw("30.00", x: 740, y: 625, size: 44)
            draw("优惠", x: 80, y: 750, size: 44)
            draw("6.50", x: 765, y: 750, size: 44)
        }
        draw("支付时间", x: 80, y: 945, size: 40)
        draw("2026-11-02 14:30:00", x: 425, y: 945, size: 40)
        draw("交易单号", x: 80, y: 1080, size: 40)
        draw("1234567890123456", x: 460, y: 1080, size: 40)
        draw("商户名称", x: 80, y: 1215, size: 40)
        draw("测试早餐店", x: 660, y: 1215, size: 40)
        return bitmap.representation(using: .png, properties: [:])!
    }

    @MainActor
    static func main() throws {
        let invalid = try ReceiptReader.scan(Data([0, 1, 2, 3]))
        precondition(invalid == nil)
        var scans = [Sample]()
        for dark in [false, true] {
            let png = screenshot(dark: dark)
            let outside = try ReceiptReader.scan(png, crop: CGRect(x: 959, y: 50, width: 100, height: 10))
            precondition(outside == nil)
            guard let scan = try ReceiptReader.scan(png), !scan.lines.isEmpty else {
                fatalError("Vision failed to read the generated receipt")
            }
            let amount = dark ? CGRect(x: 235, y: 365, width: 485, height: 200)
                              : CGRect(x: 575, y: 360, width: 365, height: 170)
            scans.append(Sample(full: scan, detail: try ReceiptReader.scan(png, crop: amount)))
        }
        FileHandle.standardOutput.write(try JSONEncoder().encode(scans))
    }
}
#endif
