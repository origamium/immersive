import AVKit
import AcousticTransport
import CoreImage.CIFilterBuiltins
import CryptoKit
import DisplayCore
import SwiftUI

/// Keeps the HDMI output in Dolby Atmos while a file in Apple's spatial format plays. That format has height channels, but
/// tvOS switches the output over only for a Dolby stream, so a silent one runs beside it.
/// Method and measurements: https://github.com/kristofferR/SpatialAudioBridge/blob/main/docs/atmos-output.md
@MainActor private final class AtmosCarrier {
    static let stream = Bundle.main.url(forResource: "silent-atmos", withExtension: "mp4")
    private let player = AVQueuePlayer()
    private let looper: AVPlayerLooper

    init?() {
        guard let stream = Self.stream else { return nil }
        looper = AVPlayerLooper(player: player, templateItem: AVPlayerItem(url: stream))
        player.automaticallyWaitsToMinimizeStalling = false
        player.play()
    }

    /// A stream that stays loaded disturbs Dolby Digital Plus playback.
    func stop() {
        player.pause()
        looper.disableLooping()
        player.removeAllItems()
    }
}

/// Playback endpoint for the paired iPhone: test signals for acoustics, pattern programs for Display Lab.
@MainActor final class TVEndpoint: ObservableObject {
    @Published var status = "受信を開始すると、iPhoneから操作できます。"
    @Published var active = false
    @Published var connected = 0
    /// The loudspeaker or file that is playing.
    @Published var playingTitle: String?
    @Published var displayRun: PatternRun?
    @Published var pairingQR: UIImage?
    /// True from the cover appearing until its dismissal has finished.
    var coverUp = false

    private let name = UIDevice.current.name
    private var server: LinkServer?
    private let lease = LinkLease()
    private var watchdog: Timer?
    private var observers: [NSObjectProtocol] = []
    private var player: AVQueuePlayer?
    private var looper: AVPlayerLooper?
    private var carrier: AtmosCarrier?
    private var outputs: [String] = []
    private var prepared = false, playing = false, preparedUntil = Date.distantPast
    private var lastLedger: Ledger?
    private var uploads: [String: (handle: FileHandle, url: URL, bytes: Int, written: Int, hash: SHA256, ext: String)] = [:]

    init() {
        clearAssets()
        showPairing()
    }

    /// Media the iPhone sent for this connection. The iPhone keeps the originals; nothing here outlives the connection.
    private let assets = FileManager.default.temporaryDirectory.appendingPathComponent("assets", isDirectory: true)

    private func clearAssets() {
        uploads.values.forEach { try? $0.handle.close() }
        uploads = [:]
        try? FileManager.default.removeItem(at: assets)
        try? FileManager.default.createDirectory(at: assets, withIntermediateDirectories: true)
    }

    func start() {
        do {
            let server = LinkServer(pairing: try LinkIdentity.load(name: name, kind: .tv)) { [weak self] op, body in
                guard let self else { throw TransportError.message("Apple TVの受信が停止しています") }
                return try await self.handle(op, body)
            }
            server.onConnections = { [weak self] count in
                Task { @MainActor in
                    guard let self else { return }
                    self.connected = count
                    // A run through all loudspeakers takes longer than the screen saver waits.
                    UIApplication.shared.isIdleTimerDisabled = count > 0
                    if count == 0, self.busy { self.halt("iPhoneとの接続が切れたため停止しました") }
                    else { self.status = count > 0 ? "iPhoneと接続中" : "iPhoneからの接続を待っています" }
                    if count == 0 { self.clearAssets() }
                }
            }
            server.onFailure = { [weak self] message in Task { @MainActor in self?.status = "待ち受けに失敗: \(message)" } }
            try server.start()
            self.server = server
            active = true
            status = "iPhoneからの接続を待っています"
            for name in [AVAudioSession.interruptionNotification, AVAudioSession.routeChangeNotification, UIApplication.didEnterBackgroundNotification] {
                observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                    Task { @MainActor in
                        guard let self, self.playing else { return }
                        // Switching the same HDMI output to another format is announced as a route change too.
                        if name == AVAudioSession.routeChangeNotification, Self.currentOutputs() == self.outputs { return }
                        self.halt("音声経路またはアプリ状態の変化で停止しました")
                    }
                })
            }
            watchdog = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    guard let self else { return }
                    if (self.playing || self.displayRun?.phase == .running) && self.lease.expired { self.halt("リース切れで停止しました") }
                    if self.prepared && !self.playing && Date() > self.preparedUntil { self.halt("準備の有効期限が切れました") }
                }
            }
        } catch {
            status = error.localizedDescription
        }
    }

    func stop() {
        halt(nil)
        watchdog?.invalidate()
        watchdog = nil
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers = []
        server?.stop()
        server = nil
        clearAssets()
        active = false
        connected = 0
        UIApplication.shared.isIdleTimerDisabled = false
        status = "受信を停止しました"
    }

    /// tvOS suspends the app soon after it has left the screen, which ends every connection. Receiving goes on once it is back.
    private var away = false
    func leave() { if active { stop(); away = true } }
    func comeBack() { if away { away = false; start() } }

    /// A new key: every iPhone has to scan the code again.
    func resetPairing() {
        do {
            _ = try LinkIdentity.reset(name: name, kind: .tv)
            showPairing()
            status = "ペアリングをやり直しました。iPhoneで新しいコードを読み取ってください。"
        } catch {
            status = error.localizedDescription
        }
    }

    private func showPairing() {
        guard let pairing = try? LinkIdentity.load(name: name, kind: .tv) else { return }
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(pairing.uri.utf8)
        if let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 10, y: 10)),
           let cg = CIContext().createCGImage(output, from: output.extent) { pairingQR = UIImage(cgImage: cg) }
    }

    private var busy: Bool { prepared || playing || displayRun != nil }

    private func halt(_ reason: String?) {
        player?.pause()
        looper?.disableLooping()
        looper = nil
        player = nil
        carrier?.stop()
        carrier = nil
        playingTitle = nil
        prepared = false
        playing = false
        lease.clear()
        displayRun?.stop()
        if let reason { status = reason }
    }

    private func handle(_ op: String, _ body: [String: Any]) async throws -> [String: Any] {
        switch op {
        case "hello":
            let audio = AVAudioSession.sharedInstance(), screen = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.screen }.first
            let display = DisplayCapabilities(routes: DisplayRoute.allCases, eligibleForHDRPlayback: AVPlayer.eligibleForHDRPlayback,
                                              criteriaMatchingEnabled: keyWindow()?.avDisplayManager.isDisplayCriteriaMatchingEnabled ?? false,
                                              maximumFramesPerSecond: screen?.maximumFramesPerSecond ?? 0, systemVersion: UIDevice.current.systemVersion)
            return ["kind": "tv", "name": name, "capabilities": [
                "platform": "tvOS", "systemVersion": UIDevice.current.systemVersion, "actualRate": audio.sampleRate,
                "channels": audio.outputNumberOfChannels, "maximumChannels": audio.maximumOutputNumberOfChannels,
                "atmosCarrier": AtmosCarrier.stream != nil,
                "display": try JSON.object(display),
            ]]
        case "asset.has":
            return ["present": asset(body["sha256"] as? String ?? "") != nil]
        case "asset.begin":
            return try beginUpload(body)
        case "asset.chunk":
            return try writeChunk(body)
        case "asset.end":
            return try finishUpload(body)
        case "prepare":
            guard !busy else { throw TransportError.message("別の再生・表示を準備中です") }
            lastLedger = nil
            return body["kind"] as? String == "display" ? try await prepareDisplay(body) : try await prepareAcoustic(body)
        case "start":
            if let run = displayRun {
                guard run.phase == .ready else { throw TransportError.message("表示の準備ができていません") }
                lease.renew()
                run.start()
                status = "パターンを表示中"
                return ["playing": true]
            }
            guard prepared, !playing, let player else { throw TransportError.message("準備済みの素材がありません") }
            lease.renew()
            playing = true
            player.play()
            status = "テスト信号を再生中"
            return ["playing": true]
        case "renew":
            guard playing || displayRun?.phase == .running else { throw TransportError.message("再生していません") }
            lease.renew()
            return ["leaseSeconds": 5]
        case "stop":
            halt("停止")
            if let lastLedger { return ["stopped": true, "ledger": try JSON.object(lastLedger)] }
            return ["stopped": true]
        default:
            throw TransportError.message("未対応の操作です: \(op)")
        }
    }

    // MARK: Display Lab

    private func prepareDisplay(_ body: [String: Any]) async throws -> [String: Any] {
        let payload = try JSON.decode(PreparePayload.self, from: body)
        try payload.program.validate()
        // A run assigned while the previous cover is still dismissing never gets its view on screen.
        for _ in 0..<50 where coverUp { try await Task.sleep(for: .milliseconds(100)) }
        guard !coverUp else { throw TransportError.message("前の表示を閉じられませんでした") }
        guard !busy else { throw TransportError.message("別の再生・表示を準備中です") }
        let run = PatternRun(program: payload.program, route: payload.route ?? .metal)
        run.onFinish = { [weak self, weak run] ledger in
            guard let self else { return }
            lastLedger = ledger
            lease.clear()
            if displayRun === run { displayRun = nil }
        }
        displayRun = run
        status = "表示を準備中"
        // The full-screen view prepares the run once it is on screen.
        for _ in 0..<300 {
            if run.phase == .ready, let status = run.status { return ["ready": true, "display": try JSON.object(status)] }
            if run.phase == .finished { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        let reason = run.error ?? "表示の準備がタイムアウトしました"
        halt(reason)
        throw TransportError.message(reason)
    }

    // MARK: Acoustics

    private static func currentOutputs() -> [String] { AVAudioSession.sharedInstance().currentRoute.outputs.map(\.uid) }

    /// Loads one file. `loop` repeats it without a gap until `stop`.
    private func prepareAcoustic(_ body: [String: Any]) async throws -> [String: Any] {
        guard let sha = body["asset"] as? String, let file = asset(sha) else { throw TransportError.message("素材がApple TVにありません。iPhoneから送ってください") }
        let audio = AVAudioSession.sharedInstance()
        try audio.setCategory(.playback, mode: .moviePlayback)
        try audio.setSupportsMultichannelContent(true)
        try audio.setActive(true)
        let media = AVURLAsset(url: file)
        guard try await media.load(.isPlayable) else { throw TransportError.message("Apple TVで再生できない素材です") }
        let duration = try await media.load(.duration).seconds
        guard duration > 1, duration < 90 else { throw TransportError.message("素材の長さは1〜90秒です") }
        let codec = try await media.loadTracks(withMediaType: .audio).first?.load(.formatDescriptions).first?.mediaSubType.rawValue
        guard !busy else { throw TransportError.message("別の再生・表示を準備中です") }
        let player = AVQueuePlayer(), item = AVPlayerItem(asset: media)
        player.automaticallyWaitsToMinimizeStalling = false
        if body["loop"] as? Bool == true { looper = AVPlayerLooper(player: player, templateItem: item) } else { player.insert(item, after: nil) }
        self.player = player
        let hdmi = !audio.currentRoute.outputs.isEmpty && audio.currentRoute.outputs.allSatisfy { $0.portType == .HDMI }
        if codec == kAudioFormatAPAC, hdmi { carrier = AtmosCarrier() }
        outputs = Self.currentOutputs()
        playingTitle = body["title"] as? String ?? "テスト信号"
        prepared = true
        preparedUntil = Date().addingTimeInterval(25)
        status = "再生を待っています"
        return ["ready": true, "duration": duration, "atmosCarrier": carrier != nil,
                "output": ["name": audio.currentRoute.outputs.map(\.portName).joined(separator: ", "), "hdmi": hdmi, "channels": audio.maximumOutputNumberOfChannels, "sampleRate": audio.sampleRate]]
    }

    private func asset(_ sha: String) -> URL? {
        guard sha.count == 64, sha.allSatisfy({ "0123456789abcdef".contains($0) }) else { return nil }
        return (try? FileManager.default.contentsOfDirectory(at: assets, includingPropertiesForKeys: nil))?
            .first { $0.deletingPathExtension().lastPathComponent == sha && $0.pathExtension != "partial" }
    }

    private func beginUpload(_ body: [String: Any]) throws -> [String: Any] {
        guard let sha = body["sha256"] as? String, sha.count == 64, let bytes = body["bytes"] as? Int, bytes > 0, bytes <= 512 * 1024 * 1024,
              let ext = (body["filename"] as? String).map({ URL(fileURLWithPath: $0).pathExtension.lowercased() }),
              ["mp4", "m4a", "mov", "ec3"].contains(ext) else { throw TransportError.message("素材の情報が不正です") }
        if asset(sha) != nil { return ["present": true] }
        if let stale = uploads.removeValue(forKey: sha) { try? stale.handle.close() }
        let url = assets.appendingPathComponent("\(sha).partial")
        FileManager.default.createFile(atPath: url.path, contents: nil)
        uploads[sha] = (try FileHandle(forWritingTo: url), url, bytes, 0, SHA256(), ext)
        return ["present": false]
    }

    private func writeChunk(_ body: [String: Any]) throws -> [String: Any] {
        guard let sha = body["sha256"] as? String, var upload = uploads[sha], let offset = body["offset"] as? Int, offset == upload.written,
              let data = (body["data"] as? String).flatMap({ Data(base64Encoded: $0) }), upload.written + data.count <= upload.bytes else {
            throw TransportError.message("素材の送信順序が不正です")
        }
        try upload.handle.write(contentsOf: data)
        upload.hash.update(data: data)
        upload.written += data.count
        uploads[sha] = upload
        return ["written": upload.written]
    }

    private func finishUpload(_ body: [String: Any]) throws -> [String: Any] {
        guard let sha = body["sha256"] as? String, let upload = uploads.removeValue(forKey: sha) else { throw TransportError.message("送信中の素材がありません") }
        try upload.handle.close()
        let digest = upload.hash.finalize().map { String(format: "%02x", $0) }.joined()
        guard upload.written == upload.bytes, digest == sha else {
            try? FileManager.default.removeItem(at: upload.url)
            throw TransportError.message("素材のSHA-256が一致しません")
        }
        try FileManager.default.moveItem(at: upload.url, to: assets.appendingPathComponent("\(sha).\(upload.ext)"))
        return ["present": true]
    }

    private func keyWindow() -> UIWindow? {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
    }
}

struct TVView: View {
    @StateObject private var model = TVEndpoint()
    @State private var checking = DisplayCheckView.launchRequest != nil
    @Environment(\.scenePhase) private var phase

    var body: some View {
        HStack(alignment: .top, spacing: 60) {
            VStack(alignment: .leading, spacing: 24) {
                Text("Acoustic Lab").font(.largeTitle)
                HStack {
                    Button(model.active ? "受信・再生を停止" : "受信を開始") { model.active ? model.stop() : model.start() }
                    if !model.active {
                        Button("出力確認") { checking = true }
                        Button("ペアリングをやり直す") { model.resetPairing() }
                    }
                }
                if let title = model.playingTitle { Text(title).font(.title) }
                Text(model.status).foregroundStyle(.secondary)
                Spacer()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let qr = model.pairingQR {
                VStack(spacing: 16) {
                    Image(uiImage: qr).interpolation(.none).resizable().frame(width: 360, height: 360)
                    Text("iPhoneアプリの「機器」で読み取ってペアリング").font(.callout).foregroundStyle(.secondary)
                }
            }
        }
        .padding(70)
        .preferredColorScheme(.dark)
        .onDisappear { model.stop() }
        .onChange(of: phase) { if phase == .background { model.leave() } else if phase == .active { model.comeBack() } }
        // `-receive` starts listening at launch (simulator checks without the remote).
        .onAppear { if ProcessInfo.processInfo.arguments.contains("-receive"), !model.active { model.start() } }
        .fullScreenCover(isPresented: $checking) { DisplayCheckView { checking = false } }
        .fullScreenCover(item: $model.displayRun, onDismiss: { model.coverUp = false }) { run in
            PatternRunView(run: run, autoStart: false) {}.onAppear { model.coverUp = true }
        }
    }
}

@main struct AcousticTVApp: App {
    var body: some Scene { WindowGroup { TVView() } }
}
