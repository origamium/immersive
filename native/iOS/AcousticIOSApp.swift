import AVFoundation
import SwiftUI
import UniformTypeIdentifiers
import WebKit

@main
struct AcousticIOSApp: App {
    var body: some Scene {
        WindowGroup {
            TabView {
                Tab("音響", systemImage: "waveform") { MeasurementWebView().ignoresSafeArea(edges: .bottom).preferredColorScheme(.dark) }
                Tab("ディスプレイ", systemImage: "tv") { DisplayLabView() }
                Tab("機器", systemImage: "appletvremote.gen4") { DevicesView() }
            }
            .task {
                // `-pair <uri>` pairs at launch as a scanned code would (the simulator has no camera).
                let args = ProcessInfo.processInfo.arguments
                if let i = args.firstIndex(of: "-pair"), i + 1 < args.count { _ = try? LinkHub.shared.pair(uri: args[i + 1]) }
                AvrHub.shared.resume()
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
        configuration.allowsInlineMediaPlayback = true
        configuration.setURLSchemeHandler(BundledSite(), forURLScheme: Self.origin.scheme)
        configuration.userContentController.addScriptMessageHandler(WebBridge(), contentWorld: .page, name: WebBridge.name)
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.uiDelegate = context.coordinator
        webView.navigationDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.load(URLRequest(url: URL(string: "\(Self.origin.scheme)://\(Self.origin.host)/")!))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {}

    static func isBundled(_ origin: WKSecurityOrigin) -> Bool {
        origin.protocol == Self.origin.scheme && origin.host == Self.origin.host
    }

    @MainActor
    final class Coordinator: NSObject, WKUIDelegate, WKNavigationDelegate {
        func webView(
            _ webView: WKWebView,
            requestMediaCapturePermissionFor origin: WKSecurityOrigin,
            initiatedByFrame frame: WKFrameInfo,
            type: WKMediaCaptureType,
            decisionHandler: @escaping (WKPermissionDecision) -> Void
        ) {
            guard MeasurementWebView.isBundled(origin), type == .microphone else {
                decisionHandler(.deny)
                return
            }

            switch AVCaptureDevice.authorizationStatus(for: .audio) {
            case .authorized:
                decisionHandler(.grant)
            case .notDetermined:
                AVCaptureDevice.requestAccess(for: .audio) { granted in
                    Task { @MainActor in
                        decisionHandler(granted ? .grant : .deny)
                    }
                }
            default:
                decisionHandler(.deny)
            }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let target = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }
            if target.scheme == MeasurementWebView.origin.scheme, target.host == MeasurementWebView.origin.host {
                decisionHandler(.allow)
            } else {
                decisionHandler(.cancel)
            }
        }
    }
}

/// Serves files from the bundled `dist`. Unknown paths get `index.html` (client-side routes such as `/visualizer`).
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
