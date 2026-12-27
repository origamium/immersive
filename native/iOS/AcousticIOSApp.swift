import SwiftUI
import UniformTypeIdentifiers
import WebKit

@main
struct AcousticIOSApp: App {
    @AppStorage("tab") private var tab = "acoustics"
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            TabView(selection: $tab) {
                Tab("音響", systemImage: "waveform", value: "acoustics") {
                    // The page has this background too, so that the status bar belongs to it.
                    MeasurementWebView().ignoresSafeArea(edges: .bottom).background(Color(.systemGroupedBackground))
                }
                Tab("アンプ", systemImage: "hifireceiver", value: "receiver") { ReceiverView() }
                Tab("ディスプレイ", systemImage: "tv", value: "display") { DisplayLabView() }
                Tab("機器", systemImage: "appletvremote.gen4", value: "devices") { DevicesView() }
            }
            .onChange(of: phase) { if phase == .active { LinkHub.shared.resumeBrowsing() } }
            .task {
                // `-pair <uri>` pairs at launch as a scanned code would (the simulator has no camera).
                let args = ProcessInfo.processInfo.arguments
                if let i = args.firstIndex(of: "-pair"), i + 1 < args.count { _ = try? LinkHub.shared.pair(uri: args[i + 1]) }
                // Found by the time a screen asks. Without a paired Apple TV there is no reason yet to ask for the local network.
                if !LinkHub.shared.peers.isEmpty { LinkHub.shared.startBrowsing() }
                // `-mockAVR <input>` shows the amplifier screens without a receiver.
                if let i = args.firstIndex(of: "-mockAVR"), i + 1 < args.count { AvrHub.shared.startSimulator(input: args[i + 1]) } else { AvrHub.shared.resume() }
            }
        }
    }
}

/// The Web screens built by `pnpm build`, bundled as `dist` and served from `lab://app/` so the data stays in this app.
struct MeasurementWebView: UIViewRepresentable {
    static let origin = (scheme: "lab", host: "app")

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.applicationNameForUserAgent = "AcousticIOS/1"
        // A measurement goes on while another tab is open. By default WebKit suspends a page that is not on the screen.
        configuration.preferences.inactiveSchedulingPolicy = .none
        configuration.setURLSchemeHandler(BundledSite(), forURLScheme: Self.origin.scheme)
        configuration.userContentController.addScriptMessageHandler(WebBridge(), contentWorld: .page, name: WebBridge.name)
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        // Nothing white shows up before the page is there.
        webView.isOpaque = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.load(URLRequest(url: URL(string: "\(Self.origin.scheme)://\(Self.origin.host)/")!))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {}

    static func isBundled(_ origin: WKSecurityOrigin) -> Bool {
        origin.protocol == Self.origin.scheme && origin.host == Self.origin.host
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKDownloadDelegate {
        private var exports: [ObjectIdentifier: URL] = [:]

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let target = navigationAction.request.url else { return decisionHandler(.cancel) }
            if navigationAction.shouldPerformDownload, target.scheme == "blob" { return decisionHandler(.download) }
            switch (target.scheme, target.host()) {
            case (MeasurementWebView.origin.scheme, MeasurementWebView.origin.host):
                return decisionHandler(.allow)
            case (MeasurementWebView.origin.scheme, "tab") where ["receiver", "devices"].contains(target.lastPathComponent):
                UserDefaults.standard.set(target.lastPathComponent, forKey: "tab")
            case (MeasurementWebView.origin.scheme, "signal"):
                // A test signal for a player that does not run this app.
                do {
                    show(UIActivityViewController(activityItems: [try StimulusStore.shared.file(target.lastPathComponent)], applicationActivities: nil), from: webView)
                } catch {
                    show(UIAlertController(error: error), from: webView)
                }
            case ("https", _) where navigationAction.navigationType == .linkActivated:
                UIApplication.shared.open(target)
            default:
                break
            }
            decisionHandler(.cancel)
        }

        /// iOS ends the page when memory runs short. What was recorded up to then is stored and offered again after the reload.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            Microphone.shared.stop()
            webView.reload()
        }

        // MARK: Exports (WAV / CSV / JSON / ZIP made by the page) go to the share sheet.

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = self
        }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                      completionHandler: @escaping (URL?) -> Void) {
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                let file = folder.appendingPathComponent(suggestedFilename)
                exports[ObjectIdentifier(download)] = file
                completionHandler(file)
            } catch {
                show(UIAlertController(error: error), from: download.webView)
                completionHandler(nil)
            }
        }

        func downloadDidFinish(_ download: WKDownload) {
            guard let file = exports.removeValue(forKey: ObjectIdentifier(download)) else { return }
            let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            share.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
            show(share, from: download.webView)
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            if let file = exports.removeValue(forKey: ObjectIdentifier(download)) {
                try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            }
            show(UIAlertController(error: error), from: download.webView)
        }

        private func show(_ controller: UIViewController, from view: UIView?) {
            guard let view, var presenter = view.window?.rootViewController else { return }
            while let next = presenter.presentedViewController { presenter = next }
            controller.popoverPresentationController?.sourceView = view
            controller.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
            presenter.present(controller, animated: true)
        }
    }
}

private extension UIAlertController {
    convenience init(error: Error) {
        self.init(title: "書き出せませんでした", message: error.localizedDescription, preferredStyle: .alert)
        addAction(UIAlertAction(title: "OK", style: .default))
    }
}

/// Serves files from the bundled `dist`; `/` and anything unknown get `index.html`.
final class BundledSite: NSObject, WKURLSchemeHandler {
    private let root = Bundle.main.resourceURL!.appendingPathComponent("dist", isDirectory: true).standardizedFileURL

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return task.didFailWithError(URLError(.badURL)) }
        var file = root.appendingPathComponent(url.path).standardizedFileURL
        var isDirectory: ObjCBool = false
        if !file.path.hasPrefix(root.path + "/") || !FileManager.default.fileExists(atPath: file.path, isDirectory: &isDirectory) || isDirectory.boolValue {
            file = root.appendingPathComponent("index.html")
        }
        guard let data = try? Data(contentsOf: file) else { return task.didFailWithError(URLError(.fileDoesNotExist)) }
        let type = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                        headerFields: ["Content-Type": type, "Content-Length": "\(data.count)", "Cache-Control": "no-cache"])!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
