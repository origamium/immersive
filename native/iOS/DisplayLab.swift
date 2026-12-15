import AVFoundation
import DisplayCore
import SwiftUI

/// Display Lab tab. Everything here runs on the iPhone; camera images never leave it.
struct DisplayLabView: View {
    @State private var records: [URL] = []

    var body: some View {
        NavigationStack {
            List {
                Section {
                    NavigationLink("出力とカメラの確認") { CameraCheckView(onSave: reload) }
                } footer: {
                    Text("Apple TVの「出力確認」と組で使います。iPhoneとApple TVをつながなくても使えます。")
                }
                if !records.isEmpty {
                    Section("確認の記録") {
                        ForEach(records, id: \.self) { url in
                            ShareLink(item: url) { Text(url.deletingPathExtension().lastPathComponent) }
                        }
                        .onDelete { indexes in
                            indexes.map { records[$0] }.forEach { try? FileManager.default.removeItem(at: $0) }
                            reload()
                        }
                    }
                }
            }
            .navigationTitle("ディスプレイ")
            .onAppear(perform: reload)
        }
    }

    private func reload() {
        records = DisplayStore.list("checks")
    }
}

/// Files under Application Support/DisplayLab. Protected while locked and excluded from device backups.
enum DisplayStore {
    static func directory(_ name: String) throws -> URL {
        var root = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("DisplayLab", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try root.setResourceValues(values)
        let url = root.appendingPathComponent(name, isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    static func save<T: Encodable>(_ value: T, in folder: String, name: String) throws -> URL {
        let url = try directory(folder).appendingPathComponent(name).appendingPathExtension("json")
        try JSON.encoder.encode(value).write(to: url, options: [.atomic, .completeFileProtection])
        return url
    }

    static func list(_ folder: String) -> [URL] {
        guard let dir = try? directory(folder),
              let urls = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) else { return [] }
        return urls.filter { $0.pathExtension == "json" }.sorted { $0.lastPathComponent > $1.lastPathComponent }
    }
}

/// What a check produced, written for the on-device check records.
struct CheckRecord: Codable {
    var createdAt = Date()
    var program: String
    var route: DisplayRoute
    var camera: CameraCapabilities?
    var levels: SensorLevels?
    var patches: [PatchObservation]
    var frames: [FrameObservation]
    var ladder: LadderSummary?
    var linearity: Linearity?
    var frameSummary: FrameSummary?
    var notes: [String]
}

struct CameraCheckView: View {
    let onSave: () -> Void
    @StateObject private var camera = DisplayCamera()
    @State private var checkID = "white-black"
    @State private var route = DisplayRoute.metal
    @State private var status = ""
    @State private var busy = false
    @State private var task: Task<Void, Never>?
    @State private var patches: [PatchObservation] = []
    @State private var frames: [FrameObservation] = []
    @State private var notes: [String] = []
    @State private var saved: URL?
    @State private var denied = false

    private var check: Programs.Check { Programs.check.first { $0.id == checkID } ?? Programs.check[0] }
    private var isFrames: Bool { check.program.steps.contains { if case .frames = $0 { return true }; return false } }
    private var ladder: LadderSummary? {
        check.program.steps.contains { $0.probe != nil } && !patches.isEmpty ? Analysis.ladder(program: check.program, observations: patches) : nil
    }
    private var frameSummary: FrameSummary? {
        frames.isEmpty ? nil : Analysis.frames(frames, sourceRate: check.program.refreshHz)
    }

    var body: some View {
        VStack(spacing: 0) {
            CameraPreview(session: camera.session)
                .aspectRatio(16 / 9, contentMode: .fit)
                .background(Color.black)
            Form {
                if denied {
                    Text("カメラの使用が許可されていません。設定アプリで許可してください。")
                }
                Section {
                    Picker("プログラム", selection: $checkID) {
                        ForEach(Programs.check) { Text($0.title).tag($0.id) }
                    }
                    Picker("Apple TVの描画経路", selection: $route) {
                        Text("アプリ描画").tag(DisplayRoute.metal)
                        Text("ビデオ出力").tag(DisplayRoute.video)
                    }
                } footer: {
                    Text("Apple TVで同じプログラムを選んで開始してから読み取ります。")
                }
                Section("カメラ") {
                    if let c = camera.capabilities {
                        LabeledContent("レンズ", value: c.lens)
                        LabeledContent("RAW", value: c.rawFormat ?? "非対応")
                        LabeledContent("ブラケット", value: "\(c.maxBracket)枚まで")
                        LabeledContent("露光時間", value: "1/\(Int((1 / c.exposureRange[0]).rounded()))〜\(String(format: "%.2f", c.exposureRange[1]))秒")
                        LabeledContent("240 fps", value: c.highSpeed.isEmpty ? "なし" : c.highSpeed.joined(separator: ", "))
                    }
                    LabeledContent("黒・白レベル", value: camera.levels.map { "\(Int($0.black)) / \(Int($0.white))（\($0.source)）" } ?? "未取得")
                    Button(camera.locked ? "ピントと色を固定し直す" : "ピントと色を固定") { run { try await camera.lock() } }
                        .disabled(busy || !camera.running)
                    if !isFrames {
                        Button("ダークフレームを撮る（レンズを覆って）") { run { try await camera.measureDarkFrame() } }
                            .disabled(busy || !camera.running)
                    }
                }
                Section {
                    if isFrames {
                        Button("15秒記録して解析") { recordFrames() }.disabled(busy || !camera.running)
                    } else if task == nil {
                        Button("読み取りを開始") { startReading() }.disabled(busy || !camera.running)
                    } else {
                        Button("停止", role: .destructive) { stopReading() }
                    }
                    if !status.isEmpty { Text(status).foregroundStyle(.secondary) }
                }
                if let ladder { LadderSection(summary: ladder, linearity: Analysis.linearity(patches)) }
                if let frameSummary { FrameSection(summary: frameSummary) }
                if !patches.isEmpty || !frames.isEmpty {
                    Section {
                        Button("記録を保存") { save() }
                        if let saved { ShareLink("書き出す", item: saved) }
                        Button("消去", role: .destructive) { clear() }
                    }
                }
            }
        }
        .navigationTitle("出力とカメラの確認")
        .navigationBarTitleDisplayMode(.inline)
        .task { await startCamera() }
        .onChange(of: checkID) { old, new in
            let wasFrames = Programs.check.first { $0.id == old }.map { $0.program.steps.contains { if case .frames = $0 { return true }; return false } }
            clear()
            if wasFrames != isFrames { Task { await startCamera() } }
        }
        .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
        .onDisappear {
            stopReading()
            camera.stop()
            UIApplication.shared.isIdleTimerDisabled = false
        }
    }

    private func startCamera() async {
        guard await DisplayCamera.requestAccess() else { denied = true; return }
        do {
            try await camera.start(isFrames ? .highSpeed : .still)
        } catch {
            status = error.localizedDescription
        }
    }

    private func run(_ body: @escaping () async throws -> Void) {
        busy = true
        Task {
            do { try await body() } catch { status = error.localizedDescription }
            busy = false
        }
    }

    private func startReading() {
        guard camera.locked else { status = "先にピントと色を固定してください"; return }
        let program = check.program
        task = Task {
            do {
                let prepared = try await Task.detached { try PreparedProgram(program: program) }.value
                var centre: Double?
                let last = program.steps.last { $0.probe != nil }?.id
                while !Task.isCancelled {
                    let shots = try await camera.bracket(durations: camera.durations(around: centre, count: centre == nil ? 12 : 4))
                    guard let levels = camera.levels else {
                        status = "黒レベルを取得できません。ダークフレームを撮ってください。"
                        break
                    }
                    let output = await Task.detached { StillReduction.reduce(shots, prepared: prepared, levels: levels) }.value
                    guard !Task.isCancelled else { break }
                    if let step = output.step, !output.patches.isEmpty {
                        patches += output.patches
                        if let best = Analysis.selectExposure(output.patches) {
                            centre = best.exposureSeconds
                        } else {
                            centre = (output.patches.map(\.exposureSeconds).min() ?? 0.001) / 4
                        }
                        status = "ステップ\(step)を読みました（位置誤差 \(String(format: "%.1f", (output.registrationError ?? 0) * 100))%）"
                        if step == last { status += "。最後の段です"; break }
                    } else {
                        if let reason = output.reason { status = reason }
                        if output.step == nil { centre = nil }
                    }
                }
            } catch {
                status = error.localizedDescription
            }
            task = nil
        }
    }

    private func stopReading() {
        task?.cancel()
        task = nil
    }

    private func recordFrames() {
        let session = check.program.session
        run {
            status = "記録中…続けてApple TVでフレーム列を開始してください"
            let url = try await camera.record(seconds: 15)
            status = "解析中…"
            frames = try await DisplayCamera.analyzeFrames(url: url, session: session) { progress in
                Task { @MainActor in status = "解析中… \(Int(progress * 100))%" }
            }
            status = "\(frames.count)フレームを解析しました"
        }
    }

    private func save() {
        let record = CheckRecord(program: check.id, route: route, camera: camera.capabilities, levels: camera.levels,
                                 patches: patches, frames: frames, ladder: ladder, linearity: patches.isEmpty ? nil : Analysis.linearity(patches),
                                 frameSummary: frameSummary, notes: notes + [status].filter { !$0.isEmpty })
        let stamp = ISO8601DateFormatter().string(from: record.createdAt).replacingOccurrences(of: ":", with: "")
        do {
            saved = try DisplayStore.save(record, in: "checks", name: "\(stamp)-\(check.id)-\(route.rawValue)")
            onSave()
        } catch {
            status = error.localizedDescription
        }
    }

    private func clear() {
        stopReading()
        patches = []
        frames = []
        notes = []
        saved = nil
        status = ""
    }
}

struct LadderSection: View {
    let summary: LadderSummary
    let linearity: Linearity

    var body: some View {
        Section("階段") {
            LabeledContent("線形性", value: linearity.residual.map { "偏差 \(percent($0))・\(linearity.pass ? "合格" : "不合格")" } ?? "検査できる露出なし")
            if summary.mode == .high {
                LabeledContent("ニー", value: summary.knee.map(level) ?? "なし")
                LabeledContent("クリップ点", value: summary.clipFound ? summary.clip.map(level) ?? "—" : "なし")
            } else {
                LabeledContent("最暗識別レベル", value: summary.minimumDiscernible.map(level) ?? "なし")
            }
            ForEach(summary.points, id: \.step) { point in
                HStack {
                    Text(level(summary.mode == .high ? point.nominalDark : point.nominalLight))
                    Spacer()
                    Text(detail(point)).foregroundStyle(.secondary).monospacedDigit()
                }
                .font(.footnote)
            }
        }
    }

    private func detail(_ p: LadderPoint) -> String {
        switch p.status {
        case .ok:
            let g = p.g.map { "g \(String(format: "%.2f", $0))" } ?? ""
            let d = p.dPrime.map { "d′ \(String(format: "%.0f", $0))" } ?? ""
            return [g, d, p.decoded ? "復号" : ""].filter { !$0.isEmpty }.joined(separator: "  ")
        case .undetermined: return "判定不能"
        case .saturated: return "飽和"
        case .banding: return "帯"
        case .noData: return "未撮影"
        }
    }

    private func level(_ value: Double) -> String {
        summary.signal == .hdr10pq ? String(format: "%.1f cd/m²（公称）", value) : "白の\(percent(value))"
    }

    private func percent(_ value: Double) -> String { String(format: "%.1f%%", value * 100) }
}

struct FrameSection: View {
    let summary: FrameSummary

    var body: some View {
        Section("フレーム列") {
            LabeledContent("実効レート", value: summary.effectiveRate.map { String(format: "%.3f fps", $0) } ?? "—")
            LabeledContent("カメラ", value: summary.cameraRate.map { String(format: "%.1f fps", $0) } ?? "—")
            LabeledContent("周期", value: cadence)
            LabeledContent("同時に現れた番号", value: "\(summary.drops)")
            LabeledContent("長い間隔", value: "\(summary.longGaps)")
            LabeledContent("読めなかったフレーム", value: String(format: "%.1f%%", summary.decodeFailureRate * 100))
            LabeledContent("間隔の分布", value: summary.intervals.map { "\($0.frames)×\($0.count)" }.joined(separator: "  "))
            if let first = summary.firstCounter, let last = summary.lastCounter { LabeledContent("番号", value: "\(first)〜\(last)") }
        }
    }

    private var cadence: String {
        switch summary.cadence {
        case .uniform: return "一定"
        case .pulldown32: return "3:2"
        case .irregular: return "不規則"
        case .insufficient: return "データ不足"
        }
    }
}

struct CameraPreview: UIViewRepresentable {
    let session: AVCaptureSession

    final class PreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }

        override func layoutSubviews() {
            super.layoutSubviews()
            let angle: CGFloat
            switch window?.windowScene?.effectiveGeometry.interfaceOrientation {
            case .landscapeLeft: angle = 180
            case .landscapeRight: angle = 0
            case .portraitUpsideDown: angle = 270
            default: angle = 90
            }
            if let connection = previewLayer.connection, connection.isVideoRotationAngleSupported(angle) {
                connection.videoRotationAngle = angle
            }
        }
    }

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        view.previewLayer.session = session
        view.previewLayer.videoGravity = .resizeAspect
        return view
    }

    func updateUIView(_ view: PreviewView, context: Context) {}
}
