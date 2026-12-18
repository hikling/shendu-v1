import UIKit
import WebKit

/// A single, static reflection below the text. The bright lip follows the
/// radius instead of whitening the whole material or blurring it twice.
private final class CrystalFinish: UIView {
    private let radius: CGFloat?
    private let light = CAGradientLayer()
    private let edge = CAGradientLayer()
    private let outline = CAShapeLayer()

    init(radius: CGFloat?) {
        self.radius = radius
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        accessibilityElementsHidden = true
        for gradient in [light, edge] {
            gradient.startPoint = CGPoint(x: 0.12, y: 0)
            gradient.endPoint = CGPoint(x: 0.82, y: 1)
            layer.addSublayer(gradient)
        }
        let white = UIColor.white
        let cool = UIColor(red: 0.42, green: 0.78, blue: 0.98, alpha: 1)
        light.colors = [white.withAlphaComponent(0.18).cgColor, white.withAlphaComponent(0).cgColor,
                        cool.withAlphaComponent(0.035).cgColor, white.withAlphaComponent(0.09).cgColor]
        light.locations = [0, 0.32, 0.84, 1]
        edge.colors = [white.withAlphaComponent(0.86).cgColor, white.withAlphaComponent(0.16).cgColor,
                       cool.withAlphaComponent(0.10).cgColor, white.withAlphaComponent(0.53).cgColor]
        edge.locations = [0, 0.28, 0.67, 1]
        outline.fillColor = nil
        outline.strokeColor = UIColor.black.cgColor
        outline.lineWidth = 1.2
        edge.mask = outline
    }

    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 2, bounds.height > 2 else { return }
        let curve = radius ?? min(bounds.width, bounds.height) / 2
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        light.frame = bounds
        light.cornerRadius = curve
        edge.frame = bounds
        outline.frame = bounds
        let inset = outline.lineWidth / 2
        outline.path = UIBezierPath(roundedRect: bounds.insetBy(dx: inset, dy: inset),
                                    cornerRadius: curve - inset).cgPath
        CATransaction.commit()
    }
}

/// Only the safe-area strip behind the clock, never a full review header.
/// Its parent is the controller's screen. Keyboard panning, scroll bounce
/// and WebKit's changing viewport cannot translate its bottom edge.
private final class ReviewStatusShade: UIView {
    private let fade = CAGradientLayer()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = Palette.paper
        fade.colors = [UIColor.black.cgColor, UIColor.black.withAlphaComponent(0.95).cgColor,
                       UIColor.black.withAlphaComponent(0.68).cgColor, UIColor.clear.cgColor]
        fade.locations = [0, 0.50, 0.73, 1]
        layer.mask = fade
    }

    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        fade.frame = bounds.height > 12 ? bounds : .zero
        CATransaction.commit()
    }
}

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
            panel.layer.borderWidth = 0.5
            panel.layer.borderColor = UIColor.white.withAlphaComponent(0.32).cgColor
        }
        let finish = CrystalFinish(radius: radius)
        finish.translatesAutoresizingMaskIntoConstraints = false
        panel.contentView.addSubview(finish)
        NSLayoutConstraint.activate([
            finish.leadingAnchor.constraint(equalTo: panel.contentView.leadingAnchor),
            finish.trailingAnchor.constraint(equalTo: panel.contentView.trailingAnchor),
            finish.topAnchor.constraint(equalTo: panel.contentView.topAnchor),
            finish.bottomAnchor.constraint(equalTo: panel.contentView.bottomAnchor)
        ])
        return panel
    }
}

/// Pass-through appearance for the actual WebKit controls. No second set of
/// actions, gesture recognizers or accessibility targets lives in this view.
@MainActor
final class GlassChrome: NSObject, WKScriptMessageHandlerWithReply {
    static let name = "shenduGlass"
    private let panel = PhoneMaterial.panel()
    private let statusShade = ReviewStatusShade(frame: .zero)
    // The scroll view owns the document, never the disc or its glyph.
    // Keeping the glyph outside the refracting material makes its position
    // independent of whatever answers are moving behind it.
    private let back = UIView()
    private let backMaterial = PhoneMaterial.panel()
    private var backTop: NSLayoutConstraint?
    private var backLeft: NSLayoutConstraint?
    private var backSize: NSLayoutConstraint?
    private let chevron = UIImageView(image: UIImage(systemName: "chevron.left",
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 18, weight: .semibold)))
    private weak var browser: WKWebView?
    private let origin: URL
    private let onReady: (WKWebView) -> Void
    private let selection = UIView()
    private var labels = [UIView]()

    init(origin: URL, onReady: @escaping (WKWebView) -> Void) {
        self.origin = origin
        self.onReady = onReady
        super.init()
        for material in [panel, back, statusShade] {
            material.isUserInteractionEnabled = false
            material.accessibilityElementsHidden = true
            material.isHidden = true
        }
        back.translatesAutoresizingMaskIntoConstraints = false
        statusShade.translatesAutoresizingMaskIntoConstraints = false
        backMaterial.translatesAutoresizingMaskIntoConstraints = false
        back.backgroundColor = UIColor.systemBackground.withAlphaComponent(0.30)
        back.addSubview(backMaterial)
        chevron.contentMode = .center
        chevron.translatesAutoresizingMaskIntoConstraints = false
        back.addSubview(chevron)
        NSLayoutConstraint.activate([
            backMaterial.topAnchor.constraint(equalTo: back.topAnchor),
            backMaterial.bottomAnchor.constraint(equalTo: back.bottomAnchor),
            backMaterial.leftAnchor.constraint(equalTo: back.leftAnchor),
            backMaterial.rightAnchor.constraint(equalTo: back.rightAnchor),
            chevron.centerXAnchor.constraint(equalTo: back.centerXAnchor),
            chevron.centerYAnchor.constraint(equalTo: back.centerYAnchor)
        ])
        selection.isHidden = true
        panel.contentView.addSubview(selection)
    }

    func attach(above browser: WKWebView) {
        guard let screen = browser.superview else { return }
        self.browser = browser
        screen.insertSubview(panel, aboveSubview: browser)
        screen.insertSubview(statusShade, aboveSubview: browser)
        screen.insertSubview(back, aboveSubview: browser)
        let top = back.topAnchor.constraint(equalTo: screen.safeAreaLayoutGuide.topAnchor)
        let left = back.leftAnchor.constraint(equalTo: screen.leftAnchor)
        let size = back.widthAnchor.constraint(equalToConstant: 46)
        NSLayoutConstraint.activate([
            top, left, size, back.heightAnchor.constraint(equalTo: back.widthAnchor),
            statusShade.topAnchor.constraint(equalTo: screen.topAnchor),
            statusShade.leadingAnchor.constraint(equalTo: screen.leadingAnchor),
            statusShade.trailingAnchor.constraint(equalTo: screen.trailingAnchor),
            statusShade.bottomAnchor.constraint(equalTo: screen.safeAreaLayoutGuide.topAnchor, constant: 12)
        ])
        backTop = top
        backLeft = left
        backSize = size
    }

    func hide() {
        panel.isHidden = true
        back.isHidden = true
        statusShade.isHidden = true
    }

    func detach() {
        hide()
        panel.removeFromSuperview()
        back.removeFromSuperview()
        statusShade.removeFromSuperview()
        browser = nil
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

    private struct BackCircle: Decodable {
        let x, y, size: CGFloat
        let disabled: Bool
        var frame: CGRect { CGRect(x: x, y: y, width: size, height: size) }

        // Match the two safe-area layouts in phone-reviews.css. The web
        // coordinates validate alignment, but never drive vertical placement.
        var inset: CGFloat { size == 44 ? 7 : 14 }
        func fits(_ viewport: CGRect, safeTop: CGFloat) -> Bool {
            (size == 44 || size == 46) && x <= viewport.width / 4 &&
                abs(y - safeTop - inset) <= 1 && viewport.contains(frame)
        }
    }

    private struct Layout: Decodable {
        let w, h, x, y, width, height: CGFloat
        let back: BackCircle?
        let items: [Item]
        let tint: Int
        let reduceMotion: Bool
        var tabs: Bool { items.first?.key == .overview }
        var frame: CGRect { CGRect(x: x, y: y, width: width, height: height) }

        func fits(_ viewport: CGRect, safeTop: CGFloat) -> Bool {
            guard abs(w - viewport.width) <= 2, abs(h - viewport.height) <= 2,
                  (0...0xffffff).contains(tint) else { return false }
            if let back, !back.fits(viewport, safeTop: safeTop) { return false }
            if items.isEmpty { return back != nil && frame == .zero }
            guard (44...100).contains(height), width >= 200, y >= h * 0.5,
                  viewport.insetBy(dx: -1, dy: -1).contains(frame) else { return false }
            let keys = items.map(\.key)
            if tabs {
                guard back == nil, keys == [.overview, .finance, .actions, .history, .dates] else { return false }
            } else {
                if let back, back.frame.maxY >= y { return false }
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
            hide()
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
              let screen = browser.superview,
              layout.fits(browser.bounds, safeTop: screen.safeAreaInsets.top) else {
            hide()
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
        // A footer refresh cannot move the circle. These constraints only
        // change on a different screen layout, never with the scroll offset.
        statusShade.isHidden = layout.back == nil
        if let circle = layout.back {
            if backSize?.constant != circle.size { backSize?.constant = circle.size }
            if backTop?.constant != circle.inset { backTop?.constant = circle.inset }
            if backLeft?.constant != circle.x { backLeft?.constant = circle.x }
            back.layer.cornerRadius = circle.size / 2
            if #unavailable(iOS 26.0) { backMaterial.layer.cornerRadius = circle.size / 2 }
            chevron.tintColor = tint
            chevron.alpha = circle.disabled ? 0.5 : 1
            back.isHidden = false
        } else {
            back.isHidden = true
        }
        guard !layout.items.isEmpty else {
            panel.isHidden = true
            return
        }
        let wasVisible = !panel.isHidden && !selection.isHidden && panel.bounds.size == layout.frame.size
        panel.frame = browser.convert(layout.frame, to: panel.superview)
        if #unavailable(iOS 26.0) { panel.layer.cornerRadius = layout.height / 2 }
        panel.isHidden = false
        if layout.tabs, let tab = layout.items.first(where: \.selected) {
            selection.isHidden = false
            selection.layer.cornerRadius = tab.h / 2
            selection.backgroundColor = tint.withAlphaComponent(0.15)
            selection.layer.borderWidth = 0.8
            selection.layer.borderColor = UIColor.white.withAlphaComponent(0.42).cgColor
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
            color = (tabs && !item.selected) || item.key == .chapters ? Palette.ink : tint
        }
        cell.alpha = item.disabled ? 0.52 : 1
        if primary {
            cell.backgroundColor = item.key == .complete ? UIColor(red: 0.64, green: 0.21, blue: 0.17, alpha: 1) : tint
            cell.layer.cornerRadius = item.h / 2
            // Use the same static lip as the dock, never a nested live blur.
            if !UIAccessibility.isReduceTransparencyEnabled {
                let finish = CrystalFinish(radius: nil)
                finish.frame = cell.bounds
                cell.addSubview(finish)
            }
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
            let selected = tabs && item.selected ? UIImage(systemName: symbol + ".fill", withConfiguration: font) : nil
            let image = UIImageView(image: selected ?? UIImage(systemName: symbol, withConfiguration: font))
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
