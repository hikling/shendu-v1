import UIKit

enum Palette {
    // The launch screen, privacy cover and browser share the same asset.
    static let paper = UIColor(named: "Paper") ?? .systemBackground
    static let ink = pair(0x193842, 0xe7f2f5)
    static let note = pair(0x47616b, 0xb2c5cd)
    static let teal = pair(0x08635c, 0x80dfcd)
    static let onAccent = pair(0xffffff, 0x092e2c)
    static let warning = pair(0xa62b21, 0xffaba0)
    static let field = pair(0xffffff, 0x162431)
    static let fieldEdge = pair(0xcad8e5, 0x455c6e)

    private static func pair(_ day: Int, _ night: Int) -> UIColor {
        UIColor { traits in
            let rgb = traits.userInterfaceStyle == .dark ? night : day
            return UIColor(red: CGFloat(rgb >> 16) / 255,
                           green: CGFloat((rgb >> 8) & 255) / 255,
                           blue: CGFloat(rgb & 255) / 255, alpha: 1)
        }
    }
}

/// The background gradients are static, even as the keyboard moves.
private final class PaperView: UIView {
    override class var layerClass: AnyClass { CAGradientLayer.self }
    private let morning = CAGradientLayer()

    override init(frame: CGRect) {
        super.init(frame: frame)
        let field = layer as! CAGradientLayer
        field.locations = [0, 0.53, 1]
        field.startPoint = CGPoint(x: 0.07, y: 0.08)
        field.endPoint = CGPoint(x: 0.85, y: 1)
        morning.type = .radial
        morning.startPoint = CGPoint(x: 0.86, y: 0.15)
        morning.endPoint = CGPoint(x: 1.47, y: 0.8)
        layer.addSublayer(morning)
        if #available(iOS 17.0, *) {
            registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: PaperView, _: UITraitCollection) in
                view.updateColors()
            }
        }
        updateColors()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { updateColors() }
    }

    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        if #unavailable(iOS 17.0) {
            if traitCollection.hasDifferentColorAppearance(comparedTo: previousTraitCollection) {
                updateColors()
            }
        }
    }

    // Gradient layers store resolved CGColors. Updating just these stops
    // preserves text selection and the current connection form.
    private func updateColors() {
        let night = traitCollection.userInterfaceStyle == .dark
        let first = night ? UIColor(red: 0.065, green: 0.20, blue: 0.205, alpha: 1)
                          : UIColor(red: 0.85, green: 0.94, blue: 0.93, alpha: 1)
        let last = night ? UIColor(red: 0.07, green: 0.12, blue: 0.20, alpha: 1)
                         : UIColor(red: 0.89, green: 0.93, blue: 0.98, alpha: 1)
        let glow = night ? UIColor(red: 0.46, green: 0.35, blue: 0.24, alpha: 0.36)
                         : UIColor(red: 1, green: 0.92, blue: 0.80, alpha: 1)
        let paper = Palette.paper.resolvedColor(with: traitCollection)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        (layer as! CAGradientLayer).colors = [first.cgColor, paper.cgColor, last.cgColor]
        morning.colors = [glow.cgColor, glow.withAlphaComponent(0).cgColor]
        CATransaction.commit()
    }

    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        morning.frame = CGRect(x: 0, y: 0, width: bounds.width, height: bounds.width * 1.32)
    }
}

final class ConnectionController: UIViewController, UITextFieldDelegate {
    var initial: Connection?
    var onConnect: ((Connection) -> Void)?
    var onForceSync: ((Connection) -> Void)?
    var onCancel: (() -> Void)?
    private let address = UITextField()
    private let smooth = UISwitch()
    private let warning = UILabel()
    private let scroll = UIScrollView()
    private var lastReveal: (size: CGSize, target: CGRect)?

    override func loadView() { view = PaperView() }

    override func viewDidLoad() {
        super.viewDidLoad()
        let stamp = UIImageView(image: UIImage(named: "Seal"))
        stamp.clipsToBounds = true
        stamp.layer.cornerRadius = 15
        stamp.layer.cornerCurve = .continuous
        stamp.widthAnchor.constraint(equalToConstant: 66).isActive = true
        stamp.heightAnchor.constraint(equalTo: stamp.widthAnchor).isActive = true
        let name = caption("慎獨", style: .largeTitle, color: Palette.ink, bold: true)
        name.accessibilityTraits = .header
        let subtitle = caption("言寡尤，行寡悔。", style: .subheadline, color: Palette.teal)
        let heading = column([stamp, name, subtitle], gap: 4)
        heading.setCustomSpacing(13, after: stamp)
        heading.alignment = .center

        let label = caption("服务器地址", style: .headline, color: Palette.ink)
        address.keyboardType = .URL
        address.attributedPlaceholder = NSAttributedString(string: "https://你的域名", attributes: [
            .foregroundColor: Palette.note
        ])
        address.text = initial?.origin.absoluteString
        address.borderStyle = .none
        address.font = .preferredFont(forTextStyle: .body)
        address.adjustsFontForContentSizeCategory = true
        address.textColor = Palette.ink
        address.autocorrectionType = .no
        address.autocapitalizationType = .none
        address.spellCheckingType = .no
        address.smartQuotesType = .no
        address.smartDashesType = .no
        address.returnKeyType = .go
        address.clearButtonMode = .whileEditing
        address.delegate = self
        address.accessibilityLabel = "慎独服务器地址"
        address.accessibilityIdentifier = "site"
        address.backgroundColor = Palette.field
        address.tintColor = Palette.teal
        address.layer.cornerRadius = 12
        address.layer.cornerCurve = .continuous
        address.addTarget(self, action: #selector(addressChanged), for: .editingChanged)
        if #available(iOS 17.0, *) {
            registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (controller: ConnectionController, _: UITraitCollection) in
                controller.updateAddressBorder()
            }
        }
        address.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 13, height: 1))
        address.leftViewMode = .always
        address.heightAnchor.constraint(greaterThanOrEqualToConstant: 52).isActive = true
        let hint = caption("填写平时登录慎独的网址，仅支持 HTTPS。", style: .footnote)
        warning.textColor = Palette.warning
        warning.font = .preferredFont(forTextStyle: .footnote)
        warning.adjustsFontForContentSizeCategory = true
        warning.numberOfLines = 0
        warning.isHidden = true
        updateAddressBorder()
        let rule = UIView()
        rule.heightAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale).isActive = true
        rule.backgroundColor = Palette.ink.withAlphaComponent(0.13)

        let title = caption("流畅优先", style: .headline, color: Palette.ink)
        smooth.isOn = initial?.smooth ?? true
        smooth.onTintColor = Palette.teal
        smooth.accessibilityLabel = "流畅优先"
        smooth.accessibilityIdentifier = "smooth"
        let row = UIStackView(arrangedSubviews: [title, smooth])
        row.alignment = .center
        row.spacing = 10
        // A centered horizontal stack otherwise absorbs all spare vertical space
        // on tall iPhones. Let large accessibility text grow the row as needed.
        let compactRow = row.heightAnchor.constraint(equalTo: smooth.heightAnchor)
        compactRow.priority = UILayoutPriority(749)
        compactRow.isActive = true
        let detail = caption("保留玻璃导航，减少列表模糊和切页动画。", style: .footnote)
        var config: UIButton.Configuration
        if #available(iOS 26.0, *) { config = .prominentGlass() }
        else { config = .filled() }
        config.baseBackgroundColor = Palette.teal
        config.baseForegroundColor = Palette.onAccent
        config.cornerStyle = .capsule
        config.title = initial == nil ? "连接慎独" : "保存设置"
        config.image = UIImage(systemName: initial == nil ? "arrow.right" : "checkmark")
        config.imagePlacement = .trailing
        config.imagePadding = 8
        config.contentInsets = NSDirectionalEdgeInsets(top: 15, leading: 18, bottom: 15, trailing: 18)
        let connect = UIButton(configuration: config)
        connect.tintColor = Palette.teal
        connect.accessibilityIdentifier = "connect"
        connect.addTarget(self, action: #selector(submit), for: .touchUpInside)

        var items: [UIView] = [label, address, hint, warning, rule, row, detail, connect]
        if initial != nil {
            var syncStyle: UIButton.Configuration
            if #available(iOS 26.0, *) { syncStyle = .glass() }
            else { syncStyle = .tinted() }
            syncStyle.baseForegroundColor = Palette.teal
            syncStyle.cornerStyle = .capsule
            syncStyle.title = "重新同步云端资源包"
            syncStyle.image = UIImage(systemName: "arrow.triangle.2.circlepath")
            syncStyle.imagePlacement = .leading
            syncStyle.imagePadding = 7
            syncStyle.contentInsets = NSDirectionalEdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 16)
            let resync = UIButton(configuration: syncStyle)
            resync.tintColor = Palette.teal
            resync.accessibilityIdentifier = "connection.resync"
            resync.addTarget(self, action: #selector(resyncBundle), for: .touchUpInside)
            items.append(resync)
        }

        let controls = column(items, gap: 9)
        controls.setCustomSpacing(19, after: hint)
        controls.setCustomSpacing(19, after: rule)
        controls.setCustomSpacing(24, after: detail)
        if initial != nil { controls.setCustomSpacing(10, after: connect) }
        controls.isLayoutMarginsRelativeArrangement = true
        controls.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 23, leading: 20, bottom: 21, trailing: 20)
        let form = PhoneMaterial.panel(radius: 28)
        form.isUserInteractionEnabled = false
        form.translatesAutoresizingMaskIntoConstraints = false
        controls.insertSubview(form, at: 0)
        NSLayoutConstraint.activate([
            form.leadingAnchor.constraint(equalTo: controls.leadingAnchor),
            form.trailingAnchor.constraint(equalTo: controls.trailingAnchor),
            form.topAnchor.constraint(equalTo: controls.topAnchor),
            form.bottomAnchor.constraint(equalTo: controls.bottomAnchor)
        ])

        let footer = caption("首次连接后代码与插画将缓存至本机，日常进入秒开。", style: .footnote)
        footer.textAlignment = .center
        let body = column([heading, controls, footer], gap: initial == nil ? 19 : 14)
        body.setCustomSpacing(initial == nil ? 32 : 20, after: heading)
        if onCancel != nil {
            let cancel: UIButton
            if #available(iOS 26.0, *) { cancel = UIButton(configuration: .glass()) }
            else { cancel = UIButton(type: .system) }
            cancel.tintColor = Palette.teal
            cancel.setTitle("返回", for: .normal)
            cancel.accessibilityIdentifier = "connection.cancel"
            cancel.titleLabel?.font = .preferredFont(forTextStyle: .body)
            cancel.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
            cancel.addTarget(self, action: #selector(cancelSettings), for: .touchUpInside)
            body.addArrangedSubview(cancel)
        }
        view.addSubview(scroll)
        scroll.addSubview(body)
        scroll.keyboardDismissMode = .interactive
        scroll.translatesAutoresizingMaskIntoConstraints = false
        body.translatesAutoresizingMaskIntoConstraints = false
        let frame = scroll.frameLayoutGuide, content = scroll.contentLayoutGuide
        let idealWidth = body.widthAnchor.constraint(equalTo: frame.widthAnchor, constant: -40)
        idealWidth.priority = .defaultHigh
        let center = body.centerYAnchor.constraint(equalTo: content.centerYAnchor)
        let minHeight = content.heightAnchor.constraint(equalTo: frame.heightAnchor)
        minHeight.priority = UILayoutPriority(249)
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            content.widthAnchor.constraint(equalTo: frame.widthAnchor),
            content.heightAnchor.constraint(greaterThanOrEqualTo: frame.heightAnchor),
            body.widthAnchor.constraint(lessThanOrEqualToConstant: 428),
            body.widthAnchor.constraint(lessThanOrEqualTo: frame.widthAnchor, constant: -40),
            body.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            body.topAnchor.constraint(greaterThanOrEqualTo: content.topAnchor, constant: 26),
            center, minHeight, idealWidth
        ])
    }

    func textFieldDidBeginEditing(_ textField: UITextField) {
        updateAddressBorder()
        requestAddressReveal()
    }

    func textFieldDidEndEditing(_ textField: UITextField) {
        updateAddressBorder()
    }

    @objc private func addressChanged() {
        if !warning.isHidden {
            warning.isHidden = true
            updateAddressBorder()
        }
    }

    private func updateAddressBorder() {
        let color = warning.isHidden ? (address.isEditing ? Palette.teal : Palette.fieldEdge) : Palette.warning
        address.layer.borderColor = color.resolvedColor(with: traitCollection).cgColor
        address.layer.borderWidth = address.isEditing || !warning.isHidden ? 1.5 : 1
    }

    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        if #unavailable(iOS 17.0) {
            if traitCollection.hasDifferentColorAppearance(comparedTo: previousTraitCollection) {
                updateAddressBorder()
            }
        }
    }

    private func requestAddressReveal() {
        lastReveal = nil
        view.setNeedsLayout()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        guard address.isFirstResponder, !scroll.bounds.isEmpty else { return }
        // Follow the keyboard layout guide and rotation, without undoing a
        // manual scroll or a drag to dismiss the keyboard.
        let size = scroll.bounds.size
        let field = address.convert(address.bounds, to: scroll)
        var target = field
        if !warning.isHidden {
            let both = field.union(warning.convert(warning.bounds, to: scroll))
            if both.height <= size.height { target = both }
        }
        guard lastReveal?.size != size || lastReveal?.target != target else { return }
        lastReveal = (size, target)
        guard !scroll.isDragging, !scroll.isDecelerating else { return }
        let margin = min(25, max(0, (size.height - target.height) / 2))
        scroll.scrollRectToVisible(target.insetBy(dx: 0, dy: -margin), animated: false)
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        submit()
        return false
    }

    @objc private func submit() {
        guard let origin = SiteURL.parse(address.text ?? "") else {
            warning.text = "请填写可信的 HTTPS 域名，地址里不要带账号或密码。"
            warning.isHidden = false
            updateAddressBorder()
            requestAddressReveal()
            UIAccessibility.post(notification: .announcement, argument: warning.text)
            return
        }
        let choice = Connection(origin: origin, smooth: smooth.isOn)
        view.endEditing(true)
        guard let initial else { onConnect?(choice); return }
        guard initial != choice else { onCancel?(); return }
        if initial.origin == choice.origin { onConnect?(choice); return }
        let alert = UIAlertController(title: "重新打开慎独？", message: "更换服务器将离开当前页面，请先保存未完成的内容。", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "继续", style: .default) { [weak self] _ in self?.onConnect?(choice) })
        present(alert, animated: true)
    }

    @objc private func resyncBundle() {
        guard let origin = SiteURL.parse(address.text ?? "") else {
            warning.text = "请填写可信的 HTTPS 域名，地址里不要带账号或密码。"
            warning.isHidden = false
            updateAddressBorder()
            requestAddressReveal()
            UIAccessibility.post(notification: .announcement, argument: warning.text)
            return
        }
        let choice = Connection(origin: origin, smooth: smooth.isOn)
        view.endEditing(true)
        if let initial, initial.origin != choice.origin {
            let alert = UIAlertController(title: "更换服务器并重新拉取？", message: "将离开当前页面并拉取新站点的离线资源包，请先保存未完成的内容。", preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "取消", style: .cancel))
            alert.addAction(UIAlertAction(title: "继续", style: .default) { [weak self] _ in self?.onForceSync?(choice) })
            present(alert, animated: true)
            return
        }
        onForceSync?(choice)
    }

    @objc private func cancelSettings() {
        view.endEditing(true)
        onCancel?()
    }

    private func column(_ views: [UIView], gap: CGFloat) -> UIStackView {
        let stack = UIStackView(arrangedSubviews: views)
        stack.axis = .vertical
        stack.spacing = gap
        return stack
    }

    private func caption(_ text: String, style: UIFont.TextStyle, color: UIColor = Palette.note,
                         bold: Bool = false) -> UILabel {
        let label = UILabel()
        label.numberOfLines = 0
        label.text = text
        label.textColor = color
        label.adjustsFontForContentSizeCategory = true
        let font = UIFont.preferredFont(forTextStyle: style)
        if bold {
            let serif = font.fontDescriptor.withDesign(.serif) ?? font.fontDescriptor
            label.font = UIFont(descriptor: serif.withSymbolicTraits(.traitBold) ?? serif, size: 0)
        } else {
            label.font = font
        }
        return label
    }
}
