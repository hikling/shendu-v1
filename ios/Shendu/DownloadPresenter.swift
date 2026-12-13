import UIKit
import WebKit

@MainActor
final class DownloadPresenter: NSObject, WKDownloadDelegate {
    private final class Export {
        var file: URL?

        func discard() {
            guard let file else { return }
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            self.file = nil
        }

        deinit { discard() }
    }

    // Once per process, remove leftovers from an interrupted share or download.
    private static let directory: URL = {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("ShenduExports", isDirectory: true)
        try? FileManager.default.removeItem(at: root)
        return root
    }()

    private weak var presenter: UIViewController?
    private weak var sheet: UIViewController?
    private let origin: URL
    private var active: [WKDownload: Export] = [:]
    private var pending: [Export] = []

    init(presenter: UIViewController, origin: URL) {
        self.presenter = presenter
        self.origin = origin
        super.init()
        _ = Self.directory
    }

    func accept(_ download: WKDownload) {
        guard presenter != nil, let url = download.originalRequest?.url, SiteURL.allows(url, origin: origin) else {
            download.cancel(nil)
            return
        }
        active[download] = Export()
        download.delegate = self
    }

    func cancelAll() {
        presenter = nil
        for download in active.keys {
            download.delegate = nil
            download.cancel(nil)
        }
        active.removeAll()
        pending.removeAll()
        sheet?.dismiss(animated: false)
        sheet = nil
    }

    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest,
                  decisionHandler: @escaping @MainActor @Sendable (WKDownload.RedirectPolicy) -> Void) {
        guard active[download] != nil, let url = request.url, SiteURL.allows(url, origin: origin) else {
            decisionHandler(.cancel)
            finish(download, failed: true)
            return
        }
        decisionHandler(.allow)
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping @MainActor @Sendable (URL?) -> Void) {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 200
        guard let export = active[download], export.file == nil,
              let url = response.url, SiteURL.allows(url, origin: origin),
              url.scheme == "blob" || (200..<300).contains(status) else {
            completionHandler(nil)
            finish(download, failed: true)
            return
        }
        do {
            let folder = Self.directory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            try FileManager.default.createDirectory(at: Self.directory, withIntermediateDirectories: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false,
                                                    attributes: [.protectionKey: FileProtectionType.complete])
            let file = folder.appendingPathComponent(Self.filename(suggestedFilename))
            export.file = file
            completionHandler(file)
        } catch {
            completionHandler(nil)
            finish(download, failed: true)
        }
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

    func downloadDidFinish(_ download: WKDownload) {
        finish(download, failed: false)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        finish(download, failed: true)
    }

    private func finish(_ download: WKDownload, failed: Bool) {
        guard let export = active.removeValue(forKey: download) else { return }
        if failed { export.discard() }
        pending.append(export)
        if pending.count == 1 { presentNext() }
    }

    private func presentNext() {
        guard let presenter, let export = pending.first else { return }
        guard presenter.viewIfLoaded?.window?.windowScene?.activationState == .foregroundActive,
              presenter.presentedViewController == nil,
              !presenter.children.contains(where: { $0.viewIfLoaded?.accessibilityViewIsModal == true }) else {
            // Wait for a site dialog, settings or the previous share to finish dismissing.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.presentNext() }
            return
        }
        let controller: UIViewController
        if let file = export.file {
            let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            share.popoverPresentationController?.sourceView = presenter.view
            share.popoverPresentationController?.sourceRect = presenter.view.bounds
            share.completionWithItemsHandler = { [weak self] _, _, _, error in
                let failed = error != nil
                DispatchQueue.main.async { [weak self] in self?.dismissed(failed: failed) }
            }
            controller = share
        } else {
            let alert = UIAlertController(title: "文件导出失败", message: "请重新导出并存储到“文件”。", preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "好", style: .default) { [weak self] _ in self?.dismissed() })
            controller = alert
        }
        sheet = controller
        presenter.present(controller, animated: true)
    }

    private func dismissed(failed: Bool = false) {
        guard let export = pending.first else { return }
        sheet = nil
        export.discard()
        if !failed { pending.removeFirst() }
        presentNext()
    }
}
