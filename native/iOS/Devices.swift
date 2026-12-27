import AVFoundation
import AcousticCore
import AcousticTransport
import CryptoKit
import DisplayCore
import Network
import SwiftUI
import UniformTypeIdentifiers

/// Apple TV endpoints paired by QR code, reached over the local network.
@MainActor final class LinkHub: ObservableObject {
    static let shared = LinkHub()

    struct Endpoint: Identifiable, Equatable {
        let id: String
        let name: String
        let kind: LinkKind
        let paired: Bool
        let online: Bool
    }

    @Published private(set) var peers = LinkPeers.all()
    @Published private(set) var found: [LinkBrowser.Found] = []
    private let browser = LinkBrowser()
    private var clients: [String: LinkClient] = [:]
    private var browsing = false

    var endpoints: [Endpoint] {
        let online = Set(found.map(\.id))
        var list = peers.map { Endpoint(id: $0.id, name: $0.name, kind: $0.kind, paired: true, online: online.contains($0.id)) }
        list += found.filter { f in !peers.contains { $0.id == f.id } }
            .map { Endpoint(id: $0.id, name: $0.name, kind: $0.kind, paired: false, online: true) }
        return list
    }

    func startBrowsing() {
        guard !browsing else { return }
        browsing = true
        browser.onChange = { [weak self] found in Task { @MainActor in self?.found = found } }
        browser.start()
    }

    /// The app is back on the screen. iOS ends the search of an app that was away.
    func resumeBrowsing() { if browsing { browser.start() } }

    func pair(uri: String) throws -> LinkPairing {
        guard let pairing = LinkPairing(uri: uri) else { throw TransportError.message("Immersive Labのペアリングコードではありません") }
        try LinkPeers.save(pairing)
        clients.removeValue(forKey: pairing.id)?.close()
        peers = LinkPeers.all()
        return pairing
    }

    func unpair(_ id: String) {
        LinkPeers.remove(id)
        clients.removeValue(forKey: id)?.close()
        peers = LinkPeers.all()
    }

    func request(_ id: String, _ op: String, _ body: [String: Any] = [:], timeout: Double = 30) async throws -> [String: Any] {
        try await client(id).request(op, body, timeout: timeout)
    }

    private func client(_ id: String) async throws -> LinkClient {
        if let client = clients[id], client.isOpen { return client }
        guard let pairing = peers.first(where: { $0.id == id }) else { throw TransportError.message("ペアリングされていない機器です") }
        startBrowsing()
        var target = found.first { $0.id == id }
        for _ in 0..<30 where target == nil {
            try await Task.sleep(for: .milliseconds(100))
            target = found.first { $0.id == id }
        }
        guard let target else { throw TransportError.message("\(pairing.name)が見つかりません。受信を開始しているか、同じネットワークか確認してください") }
        let client = LinkClient(endpoint: target.endpoint, secret: pairing.secret)
        client.onClose = { [weak self] in Task { @MainActor in if self?.clients[id] === client { self?.clients[id] = nil } } }
        try await client.connect()
        clients[id] = client
        return client
    }

    /// Sends a test signal to an Apple TV unless it already has it.
    func push(_ sha: String, to id: String) async throws {
        if try await request(id, "asset.has", ["sha256": sha])["present"] as? Bool == true { return }
        let url = try StimulusStore.shared.file(sha)
        let size = try FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int ?? 0
        if try await request(id, "asset.begin", ["sha256": sha, "bytes": size, "filename": url.lastPathComponent])["present"] as? Bool == true { return }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var offset = 0
        while let chunk = try handle.read(upToCount: 1024 * 1024), !chunk.isEmpty {
            _ = try await request(id, "asset.chunk", ["sha256": sha, "offset": offset, "data": chunk.base64EncodedString()])
            offset += chunk.count
        }
        _ = try await request(id, "asset.end", ["sha256": sha], timeout: 120)
    }
}

// MARK: - Stimuli

/// A media file the owner brought in, kept on the iPhone. `id` is its SHA-256.
struct StimulusRecord: Codable, Identifiable, Equatable {
    var id: String
    var filename: String
    var bytes: Int
    var mediaProfile: String
    var createdAt: Date
    /// Measurement context the file was made for (speaker, sweep profile, timing reference).
    var context: JSONValue
}

@MainActor final class StimulusStore {
    static let shared = StimulusStore()
    static let extensions = ["mp4", "m4a", "mov", "ec3"]
    /// Files made in this session by SHA-256. They are only a cache: the same request gives the same audio again.
    private var made: [String: URL] = [:]

    private func folder(_ base: FileManager.SearchPathDirectory, _ name: String) throws -> URL {
        let url = try FileManager.default.url(for: base, in: .userDomainMask, appropriateFor: nil, create: true).appendingPathComponent(name, isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    func all() -> [StimulusRecord] {
        guard let url = try? folder(.applicationSupportDirectory, "Stimuli").appendingPathComponent("index.json"), let data = try? Data(contentsOf: url) else { return [] }
        return (try? JSON.decoder.decode([StimulusRecord].self, from: data)) ?? []
    }

    func file(_ sha: String) throws -> URL {
        if let url = made[sha], FileManager.default.fileExists(atPath: url.path) { return url }
        guard let record = all().first(where: { $0.id == sha }) else { throw TransportError.message("素材が見つかりません") }
        let url = try folder(.applicationSupportDirectory, "Stimuli").appendingPathComponent("\(sha).\(URL(fileURLWithPath: record.filename).pathExtension.lowercased())")
        guard FileManager.default.fileExists(atPath: url.path) else { throw TransportError.message("素材ファイルがありません") }
        return url
    }

    /// Writes a test signal and returns its SHA-256.
    func make(_ signal: StimulusFile) async throws -> String {
        let s = signal.sweep
        let recipe = [signal.signal.rawValue, signal.speaker, signal.reference, signal.format.rawValue] + [s.sampleRate, s.sweepSeconds, s.startHz, s.endHz, s.amplitudeDBFS].map { "\($0)" }
        let folder = try folder(.cachesDirectory, "TestSignals-1"), url = folder.appendingPathComponent(recipe.joined(separator: "_") + ".mp4")
        let sha = try await Task.detached(priority: .userInitiated) {
            if !FileManager.default.fileExists(atPath: url.path) {
                let draft = folder.appendingPathComponent(UUID().uuidString + ".mp4")
                try signal.write(to: draft)
                try FileManager.default.moveItem(at: draft, to: url)
            }
            return try Self.sha256(url)
        }.value
        made[sha] = url
        return sha
    }

    private nonisolated static func sha256(_ url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hash = SHA256()
        while let chunk = try handle.read(upToCount: 4 * 1024 * 1024), !chunk.isEmpty { hash.update(data: chunk) }
        return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }

    /// Copies a picked file into the store.
    func add(_ source: URL, mediaProfile: String, context: JSONValue) throws -> StimulusRecord {
        let ext = source.pathExtension.lowercased()
        guard Self.extensions.contains(ext) else { throw TransportError.message("MP4 / M4A / MOV / EC3 を選んでください") }
        guard StimulusFile.Format(rawValue: mediaProfile) != nil else { throw TransportError.message("音源形式が不正です") }
        let access = source.startAccessingSecurityScopedResource()
        defer { if access { source.stopAccessingSecurityScopedResource() } }
        let size = try FileManager.default.attributesOfItem(atPath: source.path)[.size] as? Int ?? 0
        guard size > 0, size <= 512 * 1024 * 1024 else { throw TransportError.message("ファイルは512 MiB以下にしてください") }
        let sha = try Self.sha256(source), folder = try folder(.applicationSupportDirectory, "Stimuli"), target = folder.appendingPathComponent("\(sha).\(ext)")
        if !FileManager.default.fileExists(atPath: target.path) { try FileManager.default.copyItem(at: source, to: target) }
        let record = StimulusRecord(id: sha, filename: source.lastPathComponent, bytes: size, mediaProfile: mediaProfile, createdAt: Date(), context: context)
        try save(all().filter { $0.id != sha } + [record])
        return record
    }

    func remove(_ sha: String) throws {
        if let url = try? file(sha) { try? FileManager.default.removeItem(at: url) }
        try save(all().filter { $0.id != sha })
    }

    private func save(_ records: [StimulusRecord]) throws {
        try JSON.encoder.encode(records).write(to: folder(.applicationSupportDirectory, "Stimuli").appendingPathComponent("index.json"), options: [.atomic, .completeFileProtection])
    }
}

// MARK: - Views

struct DevicesView: View {
    @ObservedObject private var hub = LinkHub.shared
    @ObservedObject private var avr = AvrHub.shared
    @StateObject private var finder = ReceiverFinder()
    @State private var scanning = false
    @State private var message = ""
    /// Why the scanner cannot run: `true` when camera access is denied.
    @State private var unavailable: Bool?
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var phase

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(hub.endpoints) { endpoint in
                        LabeledContent(endpoint.name, value: endpoint.paired ? (endpoint.online ? "接続できます" : "見つかりません") : "未ペアリング")
                            .swipeActions { if endpoint.paired { Button("解除", role: .destructive) { hub.unpair(endpoint.id) } } }
                    }
                    Button("コードを読み取ってペアリング") { unavailable = nil; scanning = true }
                    if !message.isEmpty { Text(message).foregroundStyle(.secondary) }
                } header: {
                    Text("Apple TV")
                }
                Section {
                    if avr.running {
                        LabeledContent(avr.state?.friendlyName ?? avr.host, value: avr.reachable ? "接続しています" : "応答がありません")
                        Button("接続を解除", role: .destructive) { avr.stop() }
                    } else {
                        ForEach(finder.found) { found in Button("\(found.id)に接続") { finder.connect(found) } }
                        LabeledContent("IPアドレス") {
                            TextField("192.168.1.10", text: $avr.host)
                                .multilineTextAlignment(.trailing)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .keyboardType(.URL)
                                .submitLabel(.join)
                                .onSubmit { avr.start() }
                        }
                    }
                } header: {
                    Text("AVアンプ")
                } footer: {
                    Text(avr.status)
                }
                .disabled(avr.connecting || finder.connecting)
            }
            .navigationTitle("機器")
            .onAppear { hub.startBrowsing(); finder.start() }
            .onDisappear { finder.stop() }
            .onChange(of: phase) { if phase == .active { finder.resume() } }
            .sheet(isPresented: $scanning) {
                NavigationStack {
                    ZStack {
                        QRScannerView(found: { value in
                            scanning = false
                            do {
                                let pairing = try hub.pair(uri: value)
                                message = "\(pairing.name)とペアリングしました"
                            } catch {
                                message = error.localizedDescription
                            }
                        }, failed: { unavailable = $0 })
                        .ignoresSafeArea()
                        if let denied = unavailable {
                            ContentUnavailableView {
                                Label("カメラを使えません", systemImage: "camera")
                            } description: {
                                Text(denied ? "設定でカメラへのアクセスを許可してください。" : "この端末ではカメラを使えません。")
                            } actions: {
                                if denied { Button("設定を開く") { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } } }
                            }
                            .background(.background)
                        }
                    }
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("閉じる") { scanning = false } } }
                }
            }
        }
    }
}

/// Reads one QR code with the back camera.
struct QRScannerView: UIViewControllerRepresentable {
    let found: (String) -> Void
    /// Called with `true` when camera access is denied, `false` when there is no usable camera.
    let failed: (Bool) -> Void

    func makeUIViewController(context: Context) -> ScannerController { ScannerController(found: found, failed: failed) }
    func updateUIViewController(_ controller: ScannerController, context: Context) {}

    final class ScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
        private let session = AVCaptureSession()
        private let found: (String) -> Void
        private let failed: (Bool) -> Void
        private var done = false

        init(found: @escaping (String) -> Void, failed: @escaping (Bool) -> Void) {
            self.found = found
            self.failed = failed
            super.init(nibName: nil, bundle: nil)
        }

        required init?(coder: NSCoder) { nil }

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .black
            Task {
                guard await DisplayCamera.requestAccess() else { return failed(true) }
                guard let device = AVCaptureDevice.default(for: .video),
                      let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) else { return failed(false) }
                session.addInput(input)
                let output = AVCaptureMetadataOutput()
                guard session.canAddOutput(output) else { return failed(false) }
                session.addOutput(output)
                output.setMetadataObjectsDelegate(self, queue: .main)
                output.metadataObjectTypes = [.qr]
                let preview = AVCaptureVideoPreviewLayer(session: session)
                preview.videoGravity = .resizeAspectFill
                preview.frame = view.bounds
                view.layer.addSublayer(preview)
                let session = session
                DispatchQueue.global(qos: .userInitiated).async { session.startRunning() }
            }
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            let session = session
            DispatchQueue.global(qos: .userInitiated).async { session.stopRunning() }
        }

        func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
            guard !done, let value = objects.compactMap({ ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }).first,
                  value.hasPrefix("immersivelab://") else { return }
            done = true
            found(value)
        }
    }
}
