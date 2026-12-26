import AcousticTransport
import DisplayCore
import UIKit
import UniformTypeIdentifiers
import WebKit

/// `window.webkit.messageHandlers.acousticLab.postMessage({op, body})` for the bundled Web screens.
/// Only the main frame of `lab://app` may call it. Replies are JSON values.
@MainActor final class WebBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let name = "acousticLab"
    private var picker: DocumentPicker?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard message.frameInfo.isMainFrame, MeasurementWebView.isBundled(message.frameInfo.securityOrigin) else {
            return (nil, "このページからは操作できません")
        }
        let request = message.body as? [String: Any] ?? [:]
        let body = request["body"] as? [String: Any] ?? [:]
        do {
            return (try await handle(request["op"] as? String ?? "", body, webView: message.webView), nil)
        } catch {
            return (nil, error.localizedDescription)
        }
    }

    private func handle(_ op: String, _ body: [String: Any], webView: WKWebView?) async throws -> Any {
        let hub = LinkHub.shared, store = StimulusStore.shared
        switch op {
        case "link.endpoints":
            hub.startBrowsing()
            return hub.endpoints.map { ["id": $0.id, "name": $0.name, "kind": $0.kind.rawValue, "paired": $0.paired, "online": $0.online] }
        case "link.request":
            guard let id = body["endpoint"] as? String, let op = body["op"] as? String,
                  ["hello", "prepare", "start", "renew", "stop"].contains(op) else { throw TransportError.message("不正な操作です") }
            return try await hub.request(id, op, body["body"] as? [String: Any] ?? [:], timeout: op == "prepare" ? 45 : 15)
        case "stimulus.list":
            return try store.all().map { try JSON.object($0) }
        case "stimulus.import":
            guard let profile = body["mediaProfile"] as? String else { throw TransportError.message("音源形式を指定してください") }
            let url = try await pick(from: webView)
            return try JSON.object(try store.add(url, mediaProfile: profile, context: JSONValue(any: body["context"])))
        case "stimulus.addBundled":
            guard let filename = body["filename"] as? String, !filename.contains("/"), let profile = body["mediaProfile"] as? String,
                  let url = Bundle.main.url(forResource: filename, withExtension: nil, subdirectory: "dist/stimuli") else {
                throw TransportError.message("標準の素材がアプリにありません")
            }
            return try JSON.object(try store.add(url, mediaProfile: profile, context: JSONValue(any: body["context"])))
        case "stimulus.validate":
            guard let id = body["id"] as? String else { throw TransportError.message("素材を指定してください") }
            return try JSON.object(try store.validate(id, evidence: body["evidence"] as? [String: Any] ?? [:]))
        case "stimulus.push":
            guard let id = body["id"] as? String, let endpoint = body["endpoint"] as? String,
                  let record = store.all().first(where: { $0.id == id }) else { throw TransportError.message("素材が見つかりません") }
            try await hub.push(record, to: endpoint)
            return ["present": true]
        case "avr.available":
            return AvrHub.shared.reachable
        case "avr.request":
            guard let method = body["method"] as? String, ["GET", "POST"].contains(method), let path = body["path"] as? String else {
                throw TransportError.message("不正なAVR操作です")
            }
            return try await AvrHub.shared.request(method: method, path: path, body: body["body"])
        default:
            throw TransportError.message("未対応の操作です: \(op)")
        }
    }

    private func pick(from webView: WKWebView?) async throws -> URL {
        var presenter = webView?.window?.rootViewController
        while let next = presenter?.presentedViewController { presenter = next }
        guard let presenter else { throw TransportError.message("ファイルを選べません") }
        let types = ["mp4", "m4a", "mov", "ec3"].compactMap { UTType(filenameExtension: $0) }
        return try await withCheckedThrowingContinuation { continuation in
            let picker = DocumentPicker(types: types) { [weak self] result in
                self?.picker = nil
                continuation.resume(with: result)
            }
            self.picker = picker
            presenter.present(picker.controller, animated: true)
        }
    }
}

private final class DocumentPicker: NSObject, UIDocumentPickerDelegate {
    let controller: UIDocumentPickerViewController
    private let done: (Result<URL, Error>) -> Void

    init(types: [UTType], done: @escaping (Result<URL, Error>) -> Void) {
        controller = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
        self.done = done
        super.init()
        controller.delegate = self
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        if let url = urls.first { done(.success(url)) } else { done(.failure(TransportError.message("ファイルが選ばれていません"))) }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        done(.failure(TransportError.message("ファイルの選択を取り消しました")))
    }
}
