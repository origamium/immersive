import AVFoundation
import AcousticTransport
import CryptoKit
import DenonControl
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

    /// Sends a stored stimulus to an Apple TV unless it already has it.
    func push(_ record: StimulusRecord, to id: String, progress: @escaping (Double) -> Void = { _ in }) async throws {
        if try await request(id, "asset.has", ["sha256": record.id])["present"] as? Bool == true { return }
        let url = try StimulusStore.shared.file(record)
        let size = try FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int ?? 0
        if try await request(id, "asset.begin", ["sha256": record.id, "bytes": size, "filename": record.filename])["present"] as? Bool == true { return }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var offset = 0
        while let chunk = try handle.read(upToCount: 1024 * 1024), !chunk.isEmpty {
            _ = try await request(id, "asset.chunk", ["sha256": record.id, "offset": offset, "data": chunk.base64EncodedString()])
            offset += chunk.count
            progress(Double(offset) / Double(max(size, 1)))
        }
        _ = try await request(id, "asset.end", ["sha256": record.id], timeout: 120)
    }
}

// MARK: - Stimuli

/// A test media file for the Apple TV, kept on the iPhone. `id` is its SHA-256.
struct StimulusRecord: Codable, Identifiable, Equatable {
    var id: String
    var filename: String
    var bytes: Int
    var mediaProfile: String
    var createdAt: Date
    /// Measurement context the file was made for (speaker, sweep profile, timing reference).
    var context: JSONValue
    var channelMappingVerified: Bool
    var validation: JSONValue?
}

@MainActor final class StimulusStore {
    static let shared = StimulusStore()
    static let extensions = ["mp4", "m4a", "mov", "ec3"]

    private var directory: URL {
        get throws {
            let url = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                .appendingPathComponent("Stimuli", isDirectory: true)
            try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            return url
        }
    }

    func all() -> [StimulusRecord] {
        guard let url = try? directory.appendingPathComponent("index.json"), let data = try? Data(contentsOf: url) else { return [] }
        return (try? JSON.decoder.decode([StimulusRecord].self, from: data)) ?? []
    }

    func file(_ record: StimulusRecord) throws -> URL {
        let url = try directory.appendingPathComponent("\(record.id).\(URL(fileURLWithPath: record.filename).pathExtension.lowercased())")
        guard FileManager.default.fileExists(atPath: url.path) else { throw TransportError.message("素材ファイルがありません") }
        return url
    }

    /// Copies a picked file into the store. Registration is the owner's declaration; validation comes later.
    func add(_ source: URL, mediaProfile: String, context: JSONValue) throws -> StimulusRecord {
        let ext = source.pathExtension.lowercased()
        guard Self.extensions.contains(ext) else { throw TransportError.message("MP4 / M4A / MOV / EC3 を選んでください") }
        guard ["stereo", "multiCh", "dolbyAtmos"].contains(mediaProfile) else { throw TransportError.message("音源形式が不正です") }
        let access = source.startAccessingSecurityScopedResource()
        defer { if access { source.stopAccessingSecurityScopedResource() } }
        let size = try FileManager.default.attributesOfItem(atPath: source.path)[.size] as? Int ?? 0
        guard size > 0, size <= 512 * 1024 * 1024 else { throw TransportError.message("ファイルは512 MiB以下にしてください") }
        let handle = try FileHandle(forReadingFrom: source)
        defer { try? handle.close() }
        var hash = SHA256()
        while let chunk = try handle.read(upToCount: 4 * 1024 * 1024), !chunk.isEmpty { hash.update(data: chunk) }
        let sha = hash.finalize().map { String(format: "%02x", $0) }.joined()
        let target = try directory.appendingPathComponent("\(sha).\(ext)")
        if !FileManager.default.fileExists(atPath: target.path) { try FileManager.default.copyItem(at: source, to: target) }
        let record = StimulusRecord(id: sha, filename: source.lastPathComponent, bytes: size, mediaProfile: mediaProfile, createdAt: Date(),
                                    context: context, channelMappingVerified: false, validation: nil)
        try save(all().filter { $0.id != sha } + [record])
        return record
    }

    /// Records how the channel mapping and route were checked. Mirrors the evidence the TV requires before normal measurement.
    func validate(_ id: String, evidence: [String: Any]) throws -> StimulusRecord {
        guard var record = all().first(where: { $0.id == id }) else { throw TransportError.message("素材が見つかりません") }
        guard evidence["speakers"] is [String], (evidence["method"] as? String ?? "").count >= 20,
              (evidence["route"] as? String ?? "").count >= 5, evidence["markersVerified"] as? Bool == true else {
            throw TransportError.message("チャンネル割当て・経路・マーカーの確認内容を記録してください")
        }
        var stamped = evidence
        stamped["validatedAt"] = ISO8601DateFormatter().string(from: Date())
        record.validation = JSONValue(any: stamped)
        record.channelMappingVerified = true
        try save(all().map { $0.id == id ? record : $0 })
        return record
    }

    func remove(_ id: String) throws {
        let list = all()
        if let record = list.first(where: { $0.id == id }), let url = try? file(record) { try? FileManager.default.removeItem(at: url) }
        try save(list.filter { $0.id != id })
    }

    private func save(_ records: [StimulusRecord]) throws {
        try JSON.encoder.encode(records).write(to: directory.appendingPathComponent("index.json"), options: [.atomic, .completeFileProtection])
    }
}

// MARK: - AVR

/// The receiver is controlled from the iPhone directly. Same service and paths as the Mac loopback API.
@MainActor final class AvrHub: ObservableObject {
    static let shared = AvrHub()

    @Published var host = UserDefaults.standard.string(forKey: "avrHost") ?? ""
    @Published var fingerprint = UserDefaults.standard.string(forKey: "avrFingerprint") ?? ""
    @Published var trustCertificate = false
    @Published private(set) var running = false
    @Published private(set) var connecting = false
    /// False while a connected AVR stops answering the poll.
    @Published private(set) var reachable = false
    @Published private(set) var status = ""
    private(set) var service: ReceiverService?
    private var poll: Task<Void, Never>?

    private var receiverID: String {
        if let id = UserDefaults.standard.string(forKey: "avrReceiverID") { return id }
        let id = UUID().uuidString.lowercased()
        UserDefaults.standard.set(id, forKey: "avrReceiverID")
        return id
    }

    func inspectCertificate() {
        Task {
            do {
                fingerprint = try await DenonCertificateProbe.inspect(host: host)
                trustCertificate = false
                status = "表示された指紋がAVR本体のものか確認してから固定してください"
            } catch {
                status = error.localizedDescription
            }
        }
    }

    func start() {
        guard !connecting else { return }
        let host = host.trimmingCharacters(in: .whitespaces)
        guard !host.isEmpty else { status = "AVRのIPアドレスかホスト名を入力してください"; return }
        connecting = true
        status = "AVRに接続しています"
        Task {
            defer { connecting = false }
            do {
                let pinned = trustCertificate && !fingerprint.isEmpty ? fingerprint : UserDefaults.standard.string(forKey: "avrFingerprint")
                let directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                    .appendingPathComponent("Receivers/\(receiverID)", isDirectory: true)
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                let controller = try ReceiverController(client: DenonClient(http: DenonHTTPTransport(host: host, certificateFingerprint: pinned)),
                                                        journalURL: directory.appendingPathComponent("journal.json"))
                // Connected only once the AVR has actually answered.
                _ = try await controller.read("get_friendly_name")
                UserDefaults.standard.set(host, forKey: "avrHost")
                if let pinned { UserDefaults.standard.set(pinned, forKey: "avrFingerprint") }
                UserDefaults.standard.set(true, forKey: "avrRunning")
                service = ReceiverService(controller: controller, receiverID: receiverID)
                running = true
                reachable = true
                status = "AVRに接続しました。最初の通信は読み取りだけです"
                poll = Task {
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(5))
                        let state = await controller.refresh()
                        let ok = state.errors.count < DenonClient.statusMethods.count
                        guard !Task.isCancelled, ok != reachable else { continue }
                        reachable = ok
                        status = ok ? "AVRに再接続しました" : "AVRと通信できません。応答があるまで再試行します"
                    }
                }
            } catch {
                status = "AVRに接続できません。\(error.localizedDescription)"
            }
        }
    }

    /// Reconnects at launch if the user was connected when the app last ran.
    func resume() {
        if UserDefaults.standard.bool(forKey: "avrRunning"), !host.isEmpty { start() }
    }

    func stop() {
        poll?.cancel()
        poll = nil
        if let controller = service?.controller { Task { await controller.shutdown() } }
        service = nil
        running = false
        reachable = false
        UserDefaults.standard.set(false, forKey: "avrRunning")
        status = "AVRとの接続を止めました"
    }

    func request(method: String, path: String, body: Any?) async throws -> Any {
        guard let service else { throw TransportError.message("iPhoneアプリの「機器」でAVRに接続してください") }
        // The receiver list involves no AVR traffic; the Web screen reads it once.
        guard reachable || path == "/api/receivers" else { throw TransportError.message("AVRと通信できません。電源とネットワークを確認してください") }
        let data = try body.map { try JSONSerialization.data(withJSONObject: $0) } ?? Data()
        return try await service.route(method: method, uri: path, data: data)
    }
}

// MARK: - Views

struct DevicesView: View {
    @ObservedObject private var hub = LinkHub.shared
    @ObservedObject private var avr = AvrHub.shared
    @State private var scanning = false
    @State private var message = ""
    /// Why the scanner cannot run: `true` when camera access is denied.
    @State private var unavailable: Bool?
    @Environment(\.openURL) private var openURL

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
                } footer: {
                    Text("Apple TVで受信を開始すると、同じネットワークに表示されます。TVの画面のQRコードを読み取ってペアリングします。")
                }
                Section {
                    TextField("AVRのIPアドレス / ホスト名", text: $avr.host)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .disabled(avr.running || avr.connecting)
                    if !avr.running {
                        Button("詳細診断用の証明書を取得") { avr.inspectCertificate() }
                        if !avr.fingerprint.isEmpty {
                            Text(avr.fingerprint).font(.caption.monospaced()).textSelection(.enabled)
                            Toggle("このAVRの証明書として確認した", isOn: $avr.trustCertificate)
                        }
                    }
                    Button(avr.running ? "AVRとの接続を止める" : "AVRに接続") { avr.running ? avr.stop() : avr.start() }
                        .disabled(avr.connecting)
                    if !avr.status.isEmpty { Text(avr.status).foregroundStyle(.secondary) }
                } header: {
                    Text("AVR")
                } footer: {
                    Text("接続中は「音響」タブのAVR画面から操作できます。設定は自動で書き換えません。")
                }
            }
            .navigationTitle("機器")
            .onAppear { hub.startBrowsing() }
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
