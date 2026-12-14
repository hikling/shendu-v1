import UIKit
import WebKit

@MainActor
enum PhoneMaterial {
    static func panel(radius: CGFloat? = nil) -> UIVisualEffectView {
        let panel = UIVisualEffectView()
        if #available(iOS 26.0, *) {
            panel.effect = UIGlassEffect()
            if let radius {
                panel.cornerConfiguration = .uniformCorners(radius: .fixed(Double(radius)))
            } else {
                panel.cornerConfiguration = .capsule()
            }
        } else {
            panel.effect = UIBlurEffect(style: .systemThinMaterial)
            panel.layer.cornerCurve = .continuous
            panel.layer.cornerRadius = radius ?? 0
            panel.clipsToBounds = true
            panel.layer.borderWidth = 1
            panel.layer.borderColor = UIColor.white.withAlphaComponent(0.24).cgColor
        }
        return panel
    }
}

/// Pass-through appearance for the actual WebKit controls. No second set of
/// actions, gesture recognizers or accessibility targets lives in this view.
@MainActor
final class GlassChrome: NSObject, WKScriptMessageHandlerWithReply {
    static let name = "shenduGlass"
    let panel = PhoneMaterial.panel()
    weak var browser: WKWebView?
    private let origin: URL
    private let onReady: (WKWebView) -> Void
    private let selection = UIView()
    private var labels = [UIView]()

    init(origin: URL, onReady: @escaping (WKWebView) -> Void) {
        self.origin = origin
        self.onReady = onReady
        super.init()
        panel.isUserInteractionEnabled = false
        panel.accessibilityElementsHidden = true
        panel.isHidden = true
        selection.isHidden = true
        panel.contentView.addSubview(selection)
    }

    private enum Key: String, Decodable {
        case overview, finance, actions, history, dates = "date-marks"
        case save, previous, chapters, complete, finish, next

        var label: String {
            switch self {
            case .overview: return "概览"
            case .finance: return "收支"
            case .actions: return "验证"
            case .history: return "历史"
            case .dates: return "纪念日"
            case .save: return "保存"
            case .previous: return "上一章"
            case .chapters: return ""
            case .complete: return "完成并锁定"
            case .finish: return "回到历史记录"
            case .next: return "下一章"
            }
        }

        var symbol: String? {
            switch self {
            case .overview: return "square.grid.2x2"
            case .finance: return "wallet.pass"
            case .actions: return "checkmark.shield"
            case .history: return "book.closed"
            case .dates: return "calendar"
            case .save: return "tray.and.arrow.down"
            case .previous: return "chevron.left"
            case .chapters: return "list.bullet"
            case .next: return "arrow.right"
            default: return nil
            }
        }
    }

    private struct Item: Decodable {
        let key: Key
        let x, y, w, h: CGFloat
        let disabled, selected: Bool
        let index, count: Int?
        var frame: CGRect { CGRect(x: x, y: y, width: w, height: h) }
    }

    private struct Layout: Decodable {
        let w, h, x, y, width, height: CGFloat
        let items: [Item]
        let tint: Int
        let reduceMotion: Bool
        var tabs: Bool { items.first?.key == .overview }
        var frame: CGRect { CGRect(x: x, y: y, width: width, height: height) }

        func fits(_ viewport: CGRect) -> Bool {
            guard abs(w - viewport.width) <= 2, abs(h - viewport.height) <= 2,
                  (44...100).contains(height), width >= 200, y >= h * 0.5,
                  viewport.insetBy(dx: -1, dy: -1).contains(frame),
                  (0...0xffffff).contains(tint) else { return false }
            let keys = items.map(\.key)
            if tabs {
                guard keys == [.overview, .finance, .actions, .history, .dates] else { return false }
            } else {
                guard items.count == 3, keys[0] == .save || keys[0] == .previous,
                      keys[1] == .chapters,
                      let index = items[1].index, let count = items[1].count,
                      index >= 1, index <= count, count <= 99 else { return false }
                let last: Key = keys[0] == .save ? .complete : .finish
                guard keys[2] == (index == count ? last : .next) else { return false }
                if keys[0] == .previous && index == 1 && !items[0].disabled { return false }
            }
            let bounds = CGRect(origin: .zero, size: frame.size).insetBy(dx: -1, dy: -1)
            var edge: CGFloat = -1
            for item in items {
                guard item.w >= 35, item.h >= 40, bounds.contains(item.frame), item.x >= edge else { return false }
                edge = item.frame.maxX - 1
            }
            return true
        }
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard let browser, message.webView === browser, message.frameInfo.isMainFrame,
              let url = message.frameInfo.request.url, url.scheme == "https",
              SiteURL.allows(url, origin: origin) else {
            replyHandler(false, nil)
            return
        }
        guard !browser.isHidden else {
            panel.isHidden = true
            replyHandler(false, nil)
            return
        }
        if message.body as? String == "ready" {
            onReady(browser)
            replyHandler(true, nil)
            return
        }
        guard let object = message.body as? [String: Any], !object.isEmpty,
              let data = try? JSONSerialization.data(withJSONObject: object),
              let layout = try? JSONDecoder().decode(Layout.self, from: data),
              layout.fits(browser.bounds) else {
            panel.isHidden = true
            replyHandler(false, nil)
            return
        }
        draw(layout, in: browser)
        if #available(iOS 26.0, *) { replyHandler("liquid", nil) }
        else { replyHandler("blur", nil) }
    }

    private func draw(_ layout: Layout, in browser: WKWebView) {
        let tint = UIColor(red: CGFloat(layout.tint >> 16) / 255,
                           green: CGFloat((layout.tint >> 8) & 255) / 255,
                           blue: CGFloat(layout.tint & 255) / 255, alpha: 1)
        let wasVisible = !panel.isHidden && !selection.isHidden && panel.bounds.size == layout.frame.size
        panel.frame = browser.convert(layout.frame, to: panel.superview)
        if #unavailable(iOS 26.0) { panel.layer.cornerRadius = layout.height / 2 }
        panel.isHidden = false
        if layout.tabs, let tab = layout.items.first(where: \.selected) {
            selection.isHidden = false
            selection.layer.cornerRadius = tab.h / 2
            selection.backgroundColor = tint.withAlphaComponent(0.135)
            if wasVisible && !layout.reduceMotion && !UIAccessibility.isReduceMotionEnabled {
                UIView.animate(withDuration: 0.25, delay: 0, usingSpringWithDamping: 0.85,
                               initialSpringVelocity: 0, options: [.beginFromCurrentState, .allowUserInteraction]) {
                    self.selection.frame = tab.frame
                }
            } else {
                selection.layer.removeAllAnimations()
                selection.frame = tab.frame
            }
        } else {
            selection.isHidden = true
        }
        labels.forEach { $0.removeFromSuperview() }
        labels = layout.items.map { item in
            let cell = control(item, tabs: layout.tabs, tint: tint)
            panel.contentView.addSubview(cell)
            return cell
        }
    }

    private func control(_ item: Item, tabs: Bool, tint: UIColor) -> UIView {
        let cell = UIView(frame: item.frame)
        let primary = item.key == .next || item.key == .finish || item.key == .complete
        let vertical = tabs && item.h > 45
        let text = UILabel()
        let color: UIColor
        if primary {
            color = item.key == .complete ? .white : Palette.onAccent
        } else {
            color = tabs && !item.selected ? Palette.ink : tint
        }
        cell.alpha = item.disabled ? 0.52 : 1
        if primary {
            cell.backgroundColor = item.key == .complete ? UIColor(red: 0.64, green: 0.21, blue: 0.17, alpha: 1) : tint
            cell.layer.cornerRadius = item.h / 2
        }
        if item.key == .chapters, let index = item.index, let count = item.count {
            text.text = "\(index) / \(count)"
            text.font = .monospacedDigitSystemFont(ofSize: 14, weight: .medium)
        } else {
            text.text = item.key.label
            text.font = .systemFont(ofSize: tabs ? 11.5 : 15, weight: item.selected || !tabs ? .semibold : .medium)
        }
        text.textColor = color
        text.textAlignment = .center
        text.adjustsFontSizeToFitWidth = true
        text.minimumScaleFactor = 0.74
        var parts: [UIView] = [text]
        if let symbol = item.key.symbol {
            let font = UIImage.SymbolConfiguration(pointSize: tabs ? 19 : 14, weight: item.selected ? .semibold : .medium)
            let image = UIImageView(image: UIImage(systemName: symbol, withConfiguration: font))
            image.tintColor = color
            image.contentMode = .scaleAspectFit
            image.setContentCompressionResistancePriority(.required, for: .horizontal)
            parts.insert(image, at: item.key == .next ? 1 : 0)
        }
        let stack = UIStackView(arrangedSubviews: parts)
        stack.axis = vertical ? .vertical : .horizontal
        stack.alignment = .center
        stack.spacing = vertical ? 2 : 5
        let size = stack.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
        stack.bounds.size = CGSize(width: min(item.w - 5, size.width), height: min(item.h - 2, size.height))
        stack.center = CGPoint(x: item.w / 2, y: item.h / 2)
        cell.addSubview(stack)
        if item.key == .actions, let count = item.count, count > 0 {
            let badge = UILabel()
            badge.text = count > 99 ? "99+" : String(count)
            badge.font = .systemFont(ofSize: 10, weight: .bold)
            badge.textAlignment = .center
            badge.textColor = .white
            badge.backgroundColor = .systemRed
            badge.layer.cornerRadius = 8
            badge.clipsToBounds = true
            let width = max(16, badge.intrinsicContentSize.width + 6)
            badge.frame = CGRect(x: min(item.w - width, item.w / 2 + 4), y: 0, width: width, height: 16)
            cell.addSubview(badge)
        }
        return cell
    }
}
