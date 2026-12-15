import AVFoundation
import AVKit
import DisplayCore
import Metal
import QuartzCore
import SwiftUI

/// One pattern program on screen: preparation, display mode, frames, ledger.
@MainActor
final class PatternRun: ObservableObject, Identifiable {
    enum Phase: Equatable { case preparing, ready, running, finished }

    let id = UUID()
    let program: PatternProgram
    let route: DisplayRoute
    @Published private(set) var phase = Phase.preparing
    @Published private(set) var status: DisplayStatus?
    @Published private(set) var ledger: Ledger
    @Published private(set) var error: String?
    private(set) var prepared: PreparedProgram?
    var onFinish: ((Ledger) -> Void)?

    private var metal: MetalPatternView?
    private var video: VideoPatternView?
    private weak var window: UIWindow?

    init(program: PatternProgram, route: DisplayRoute) {
        self.program = program
        self.route = route
        ledger = Ledger(route: route)
    }

    func makeView() -> UIView {
        switch route {
        case .metal:
            let view = metal ?? MetalPatternView(run: self)
            metal = view
            return view
        case .video:
            let view = video ?? VideoPatternView(run: self)
            video = view
            return view
        }
    }

    /// Generates every symbol, requests the display mode and waits for the switch. Throws on invalid programs.
    func prepare(window: UIWindow?) async throws -> DisplayStatus {
        self.window = window
        let program = self.program
        // Ready means the view is mounted; a run without one would present nothing.
        guard route == .metal ? metal != nil : video != nil else { throw ProgramErrorMessage("表示が画面に出ていません") }
        let prepared = try await Task.detached(priority: .userInitiated) { try PreparedProgram(program: program) }.value
        self.prepared = prepared
        let modeSwitch = await DisplayMode.request(window: window, signal: program.signal, refreshHz: program.refreshHz)
        let screen = window?.windowScene?.screen
        let size: [Int]
        switch route {
        case .metal:
            metal?.configure(signal: program.signal, headroom: program.resolvedHeadroom)
            size = metal.map { [Int($0.metalLayer.drawableSize.width), Int($0.metalLayer.drawableSize.height)] } ?? []
        case .video:
            try video?.configure(signal: program.signal)
            size = [VideoPatternView.width, VideoPatternView.height]
        }
        let status = DisplayStatus(
            route: route, signal: program.signal, modeSwitch: modeSwitch,
            criteriaMatchingEnabled: window?.avDisplayManager.isDisplayCriteriaMatchingEnabled ?? false,
            eligibleForHDRPlayback: AVPlayer.eligibleForHDRPlayback,
            edrHeadroom: ["current": Double(screen?.currentEDRHeadroom ?? 1), "potential": Double(screen?.potentialEDRHeadroom ?? 1)],
            drawableSize: size, maximumFramesPerSecond: screen?.maximumFramesPerSecond ?? 0,
            systemVersion: UIDevice.current.systemVersion,
            headroom: program.signal == .hdr10pq && route == .metal ? program.resolvedHeadroom : nil,
            matrices: prepared.probeMatrices)
        self.status = status
        phase = .ready
        return status
    }

    func start() {
        guard phase == .ready, let prepared else { return }
        UIApplication.shared.isIdleTimerDisabled = true
        phase = .running
        switch route {
        case .metal: metal?.start(prepared)
        case .video: video?.start(prepared)
        }
    }

    /// Stops drawing and restores the display mode. Safe to call more than once.
    func stop() {
        guard phase != .finished else { return }
        switch route {
        case .metal: if let metal { finish(metal.stop(), completed: false) } else { finish(nil, completed: false) }
        case .video: if let video { finish(video.stop(), completed: false) } else { finish(nil, completed: false) }
        }
    }

    func fail(_ message: String) {
        error = message
        stop()
    }

    fileprivate func finish(_ result: (presented: [Double], skipped: [Int], dropped: Int?)?, completed: Bool) {
        guard phase != .finished else { return }
        phase = .finished
        UIApplication.shared.isIdleTimerDisabled = false
        window?.avDisplayManager.preferredDisplayCriteria = nil
        var ledger = Raster.ledger(route: route, presented: result?.presented ?? [], refreshHz: program.refreshHz,
                                   skipped: result?.skipped ?? [], completed: completed)
        ledger.videoDropped = result?.dropped
        self.ledger = ledger
        onFinish?(ledger)
    }
}

enum DisplayMode {
    /// Asks tvOS for a display mode matching the signal, then waits for any switch to settle.
    @MainActor static func request(window: UIWindow?, signal: DisplayCore.Signal, refreshHz: Double) async -> ModeSwitch {
        guard let window, let format = formatDescription(signal) else { return .notNeeded }
        let manager = window.avDisplayManager
        manager.preferredDisplayCriteria = AVDisplayCriteria(refreshRate: Float(refreshHz), formatDescription: format)
        guard manager.isDisplayCriteriaMatchingEnabled else { return .disabledByUser }
        var started = false
        for _ in 0..<15 {
            if manager.isDisplayModeSwitchInProgress { started = true; break }
            try? await Task.sleep(for: .milliseconds(100))
        }
        guard started else { return .notNeeded }
        for _ in 0..<100 {
            if !manager.isDisplayModeSwitchInProgress {
                // The TV often needs a moment more than the flag reports.
                try? await Task.sleep(for: .seconds(2))
                return .switched
            }
            try? await Task.sleep(for: .milliseconds(100))
        }
        return .timedOut
    }

    static func tag(_ buffer: CVPixelBuffer, _ signal: DisplayCore.Signal) {
        let hdr = signal == .hdr10pq
        CVBufferSetAttachment(buffer, kCVImageBufferColorPrimariesKey,
                              hdr ? kCVImageBufferColorPrimaries_ITU_R_2020 : kCVImageBufferColorPrimaries_ITU_R_709_2, .shouldPropagate)
        CVBufferSetAttachment(buffer, kCVImageBufferTransferFunctionKey,
                              hdr ? kCVImageBufferTransferFunction_SMPTE_ST_2084_PQ : kCVImageBufferTransferFunction_ITU_R_709_2, .shouldPropagate)
        CVBufferSetAttachment(buffer, kCVImageBufferYCbCrMatrixKey,
                              hdr ? kCVImageBufferYCbCrMatrix_ITU_R_2020 : kCVImageBufferYCbCrMatrix_ITU_R_709_2, .shouldPropagate)
    }

    /// Describes a UHD 10-bit stream with the signal's colour tags, for display mode requests.
    static func formatDescription(_ signal: DisplayCore.Signal) -> CMVideoFormatDescription? {
        let hdr = signal == .hdr10pq
        let extensions: [CFString: Any] = [
            kCMFormatDescriptionExtension_ColorPrimaries: hdr ? kCMFormatDescriptionColorPrimaries_ITU_R_2020 : kCMFormatDescriptionColorPrimaries_ITU_R_709_2,
            kCMFormatDescriptionExtension_TransferFunction: hdr ? kCMFormatDescriptionTransferFunction_SMPTE_ST_2084_PQ : kCMFormatDescriptionTransferFunction_ITU_R_709_2,
            kCMFormatDescriptionExtension_YCbCrMatrix: hdr ? kCMFormatDescriptionYCbCrMatrix_ITU_R_2020 : kCMFormatDescriptionYCbCrMatrix_ITU_R_709_2,
        ]
        var format: CMVideoFormatDescription?
        CMVideoFormatDescriptionCreate(allocator: nil, codecType: kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange,
                                       width: Int32(Layout.width), height: Int32(Layout.height),
                                       extensions: extensions as CFDictionary, formatDescriptionOut: &format)
        return format
    }
}

// MARK: - App rendering

/// CAMetalLayer at native resolution. SDR and HDR differ only in the layer's colour settings.
final class MetalPatternView: UIView, CAMetalDisplayLinkDelegate {
    override class var layerClass: AnyClass { CAMetalLayer.self }
    var metalLayer: CAMetalLayer { layer as! CAMetalLayer }

    private weak var run: PatternRun?
    private let device = MTLCreateSystemDefaultDevice()
    private var queue: MTLCommandQueue?
    private var pipeline: MTLRenderPipelineState?
    private var link: CAMetalDisplayLink?
    private var prepared: PreparedProgram?
    private var frameIndex = 0
    private var skipped: [Int] = []
    private let times = PresentedTimes()

    init(run: PatternRun) {
        self.run = run
        super.init(frame: .zero)
        backgroundColor = .black
        metalLayer.device = device
        metalLayer.pixelFormat = .bgr10a2Unorm
        metalLayer.framebufferOnly = true
        queue = device?.makeCommandQueue()
        pipeline = MetalPatternView.makePipeline(device)
    }

    required init?(coder: NSCoder) { nil }

    static let shader = """
    #include <metal_stdlib>
    using namespace metal;
    struct V { float4 position [[position]]; float code [[flat]]; };
    vertex V patternVertex(uint i [[vertex_id]], const device float4 *q [[buffer(0)]]) {
        V o; o.position = float4(q[i].xy, 0, 1); o.code = q[i].z; return o;
    }
    fragment float4 patternFragment(V v [[stage_in]]) { return float4(v.code, v.code, v.code, 1); }
    """

    static func makePipeline(_ device: MTLDevice?) -> MTLRenderPipelineState? {
        guard let device, let library = try? device.makeLibrary(source: shader, options: nil) else { return nil }
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "patternVertex")
        descriptor.fragmentFunction = library.makeFunction(name: "patternFragment")
        descriptor.colorAttachments[0].pixelFormat = .bgr10a2Unorm
        return try? device.makeRenderPipelineState(descriptor: descriptor)
    }

    func configure(signal: DisplayCore.Signal, headroom: Double) {
        let native = window?.windowScene?.screen.nativeBounds.size ?? CGSize(width: Layout.width, height: Layout.height)
        metalLayer.drawableSize = native
        switch signal {
        case .sdr709:
            // No colour matching: codes reach the output unchanged.
            metalLayer.colorspace = nil
            metalLayer.preferredDynamicRange = .standard
            metalLayer.contentsHeadroom = 0
        case .hdr10pq:
            metalLayer.colorspace = CGColorSpace(name: CGColorSpace.itur_2100_PQ)
            metalLayer.preferredDynamicRange = .high
            metalLayer.contentsHeadroom = headroom
        }
        metalLayer.toneMapMode = .never
        draw([Quad(rect: Layout.screen, code: 0)], drawable: metalLayer.nextDrawable(), record: false)
    }

    func start(_ prepared: PreparedProgram) {
        self.prepared = prepared
        frameIndex = 0
        let link = CAMetalDisplayLink(metalLayer: metalLayer)
        let rate = Float(prepared.program.refreshHz)
        link.preferredFrameRateRange = CAFrameRateRange(minimum: rate, maximum: rate, preferred: rate)
        link.preferredFrameLatency = 2
        link.delegate = self
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    func stop() -> (presented: [Double], skipped: [Int], dropped: Int?) {
        link?.invalidate()
        link = nil
        prepared = nil
        draw([Quad(rect: Layout.screen, code: 0)], drawable: metalLayer.nextDrawable(), record: false)
        return (times.values, skipped, nil)
    }

    func metalDisplayLink(_ link: CAMetalDisplayLink, needsUpdate update: CAMetalDisplayLink.Update) {
        guard let prepared else { return }
        guard let state = prepared.timeline.state(at: frameIndex) else {
            link.invalidate()
            self.link = nil
            let result = (times.values, skipped, Int?.none)
            self.prepared = nil
            draw([Quad(rect: Layout.screen, code: 0)], drawable: update.drawable, record: false)
            run?.finish(result, completed: true)
            return
        }
        frameIndex += 1
        if state.skip {
            if let counter = state.counter { skipped.append(counter) }
            return
        }
        let step = prepared.program.steps[state.stepIndex]
        draw(prepared.quads(step: step, counter: state.counter), drawable: update.drawable, record: true)
    }

    private func draw(_ quads: [Quad], drawable: CAMetalDrawable?, record: Bool) {
        guard let drawable, let queue, let pipeline, let buffer = queue.makeCommandBuffer() else { return }
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = drawable.texture
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
        pass.colorAttachments[0].storeAction = .store
        var vertices = Raster.vertices(quads, width: drawable.texture.width, height: drawable.texture.height)
        if let encoder = buffer.makeRenderCommandEncoder(descriptor: pass), !vertices.isEmpty,
           let data = queue.device.makeBuffer(bytes: &vertices, length: vertices.count * MemoryLayout<SIMD4<Float>>.stride) {
            encoder.setRenderPipelineState(pipeline)
            encoder.setVertexBuffer(data, offset: 0, index: 0)
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: vertices.count)
            encoder.endEncoding()
        }
        if record {
            let slot = times.reserve()
            #if !targetEnvironment(simulator)
            // The simulator SDK does not declare presented handlers; there the ledger reports times as unavailable.
            drawable.addPresentedHandler { [times] presented in times.set(slot, presented.presentedTime) }
            #else
            _ = slot
            #endif
        }
        buffer.present(drawable)
        buffer.commit()
    }
}

/// Presented timestamps arrive on arbitrary threads.
final class PresentedTimes: @unchecked Sendable {
    private let lock = NSLock()
    private var storage: [Double] = []

    func reserve() -> Int {
        lock.lock(); defer { lock.unlock() }
        storage.append(0)
        return storage.count - 1
    }

    func set(_ index: Int, _ value: Double) {
        lock.lock(); defer { lock.unlock() }
        if index < storage.count { storage[index] = value }
    }

    var values: [Double] {
        lock.lock(); defer { lock.unlock() }
        return storage
    }
}

// MARK: - Video output

/// AVSampleBufferDisplayLayer fed with tagged 10-bit 4:2:0 buffers at 1080p.
final class VideoPatternView: UIView {
    static let width = 1920
    static let height = 1080
    override class var layerClass: AnyClass { AVSampleBufferDisplayLayer.self }
    private var displayLayer: AVSampleBufferDisplayLayer { layer as! AVSampleBufferDisplayLayer }

    private weak var run: PatternRun?
    private let synchronizer = AVSampleBufferRenderSynchronizer()
    private let feed = DispatchQueue(label: "display.video.feed")
    private var pool: CVPixelBufferPool?
    private var signal = DisplayCore.Signal.sdr709
    // Feed state, touched only on `feed`.
    private var prepared: PreparedProgram?
    private var frameIndex = 0
    private var enqueued = 0
    private var skipped: [Int] = []
    private var cache: (step: Int, counter: Int?, buffer: CVPixelBuffer, format: CMVideoFormatDescription)?

    init(run: PatternRun) {
        self.run = run
        super.init(frame: .zero)
        backgroundColor = .black
        displayLayer.videoGravity = .resize
        synchronizer.addRenderer(displayLayer.sampleBufferRenderer)
    }

    required init?(coder: NSCoder) { nil }

    func configure(signal: DisplayCore.Signal) throws {
        self.signal = signal
        let attributes: [CFString: Any] = [
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange,
            kCVPixelBufferWidthKey: VideoPatternView.width, kCVPixelBufferHeightKey: VideoPatternView.height,
            kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
        ]
        guard CVPixelBufferPoolCreate(nil, nil, attributes as CFDictionary, &pool) == kCVReturnSuccess else {
            throw ProgramErrorMessage("画素バッファを作れません")
        }
    }

    func start(_ prepared: PreparedProgram) {
        feed.async { [self] in
            self.prepared = prepared
            frameIndex = 0
            enqueued = 0
            skipped = []
            cache = nil
        }
        let renderer = displayLayer.sampleBufferRenderer
        renderer.requestMediaDataWhenReady(on: feed) { [weak self] in self?.pump() }
        synchronizer.setRate(1, time: .zero, atHostTime: CMClockGetTime(CMClockGetHostTimeClock()) + CMTime(value: 1, timescale: 4))
    }

    func stop() -> (presented: [Double], skipped: [Int], dropped: Int?) {
        displayLayer.sampleBufferRenderer.stopRequestingMediaData()
        synchronizer.setRate(0, time: .zero)
        let result: (Int, [Int]) = feed.sync {
            prepared = nil
            return (enqueued, skipped)
        }
        displayLayer.sampleBufferRenderer.flush(removingDisplayedImage: true, completionHandler: nil)
        // Video timestamps are not reported per frame; zeros mark them unavailable.
        return ([Double](repeating: 0, count: result.0), result.1, nil)
    }

    /// Runs on `feed`.
    private func pump() {
        let renderer = displayLayer.sampleBufferRenderer
        while renderer.isReadyForMoreMediaData, let prepared {
            guard let state = prepared.timeline.state(at: frameIndex) else {
                renderer.stopRequestingMediaData()
                let total = Double(frameIndex) / prepared.program.refreshHz
                let result = (enqueued, skipped)
                self.prepared = nil
                DispatchQueue.main.asyncAfter(deadline: .now() + total - CMTimeGetSeconds(synchronizer.currentTime()) + 0.3) {
                    [weak self] in
                    Task { @MainActor in
                        let metrics = await renderer.videoPerformanceMetrics
                        self?.run?.finish(([Double](repeating: 0, count: result.0), result.1, metrics?.numberOfDroppedFrames), completed: true)
                    }
                }
                return
            }
            let index = frameIndex
            frameIndex += 1
            if state.skip {
                if let counter = state.counter { skipped.append(counter) }
                continue
            }
            guard let (buffer, format) = buffer(prepared, state: state) else { continue }
            var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: CMTimeScale(prepared.program.refreshHz)),
                                            presentationTimeStamp: CMTime(value: CMTimeValue(index), timescale: CMTimeScale(prepared.program.refreshHz)),
                                            decodeTimeStamp: .invalid)
            var sample: CMSampleBuffer?
            CMSampleBufferCreateReadyWithImageBuffer(allocator: nil, imageBuffer: buffer, formatDescription: format,
                                                     sampleTiming: &timing, sampleBufferOut: &sample)
            if let sample {
                renderer.enqueue(sample)
                enqueued += 1
            }
        }
    }

    private func buffer(_ prepared: PreparedProgram, state: FrameState) -> (CVPixelBuffer, CMVideoFormatDescription)? {
        if let cache, cache.step == state.stepIndex, cache.counter == state.counter { return (cache.buffer, cache.format) }
        guard let pool else { return nil }
        var out: CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &out) == kCVReturnSuccess, let out else { return nil }
        CVPixelBufferLockBaseAddress(out, [])
        defer { CVPixelBufferUnlockBaseAddress(out, []) }
        guard let luma = CVPixelBufferGetBaseAddressOfPlane(out, 0)?.assumingMemoryBound(to: UInt16.self),
              let chroma = CVPixelBufferGetBaseAddressOfPlane(out, 1)?.assumingMemoryBound(to: UInt16.self) else { return nil }
        let quads = prepared.quads(step: prepared.program.steps[state.stepIndex], counter: state.counter)
        // 10-bit samples sit in the upper bits of each 16-bit word.
        Raster.fill(quads, into: luma, width: VideoPatternView.width, height: VideoPatternView.height,
                    rowStride: CVPixelBufferGetBytesPerRowOfPlane(out, 0) / 2,
                    scale: Double(VideoPatternView.width) / Double(Layout.width)) { UInt16(Code.narrow(full: $0) << 6) }
        Raster.neutralChroma(chroma, rows: VideoPatternView.height / 2, rowStride: CVPixelBufferGetBytesPerRowOfPlane(out, 1) / 2,
                             value: UInt16(512 << 6))
        DisplayMode.tag(out, signal)
        var format: CMVideoFormatDescription?
        CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: out, formatDescriptionOut: &format)
        guard let format else { return nil }
        cache = (state.stepIndex, state.counter, out, format)
        return (out, format)
    }
}

struct ProgramErrorMessage: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

// MARK: - SwiftUI

struct PatternScreen: UIViewRepresentable {
    let run: PatternRun
    func makeUIView(context: Context) -> UIView { run.makeView() }
    func updateUIView(_ view: UIView, context: Context) {}
}

/// Full screen while a program is prepared and shown. Nothing is overlaid on the pattern.
struct PatternRunView: View {
    @ObservedObject var run: PatternRun
    let autoStart: Bool
    let dismiss: () -> Void

    var body: some View {
        PatternScreen(run: run)
            .ignoresSafeArea()
            .background(Color.black)
            .persistentSystemOverlays(.hidden)
            .onExitCommand {
                run.stop()
                dismiss()
            }
            .task {
                do {
                    try await Task.sleep(for: .milliseconds(200))
                    _ = try await run.prepare(window: keyWindow())
                    if autoStart { run.start() }
                } catch {
                    run.fail(error.localizedDescription)
                }
            }
            .onChange(of: run.phase) { _, phase in
                if phase == .finished { dismiss() }
            }
    }

    private func keyWindow() -> UIWindow? {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
    }
}

/// Output check without the iPhone: run any check program on either route with the remote only.
struct DisplayCheckView: View {
    /// `-displayCheck <check id>:<route>` starts a program directly (simulator checks without the remote).
    static var launchRequest: (Programs.Check, DisplayRoute)? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: "-displayCheck"), index + 1 < arguments.count else { return nil }
        let parts = arguments[index + 1].split(separator: ":").map(String.init)
        guard parts.count == 2, let check = Programs.check.first(where: { $0.id == parts[0] }),
              let route = DisplayRoute(rawValue: parts[1]) else { return nil }
        return (check, route)
    }

    let close: () -> Void
    @State private var route = DisplayRoute.metal
    @State private var run: PatternRun?
    @State private var last: (title: String, run: PatternRun)?
    @State private var launched = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Picker("描画経路", selection: $route) {
                        Text("アプリ描画（Metal）").tag(DisplayRoute.metal)
                        Text("ビデオ出力").tag(DisplayRoute.video)
                    }
                }
                Section("プログラム") {
                    ForEach(Programs.check) { check in
                        Button {
                            start(check, route: route)
                        } label: {
                            LabeledContent(check.title, value: String(format: "%.0f秒", check.program.durationSeconds))
                        }
                    }
                }
                if let last {
                    Section("前回: \(last.title)") { LedgerView(run: last.run) }
                }
            }
            .navigationTitle("出力確認")
            .toolbar { Button("閉じる", action: close) }
        }
        .background(Color.black.ignoresSafeArea())
        .fullScreenCover(item: $run) { run in
            PatternRunView(run: run, autoStart: true) { self.run = nil }
        }
        .onAppear {
            guard !launched, let (check, route) = DisplayCheckView.launchRequest else { return }
            launched = true
            self.route = route
            start(check, route: route)
        }
    }

    private func start(_ check: Programs.Check, route: DisplayRoute) {
        let run = PatternRun(program: check.program, route: route)
        // Also logged so the Xcode console keeps a copy for the check records.
        run.onFinish = { ledger in
            if let data = try? JSON.encoder.encode(ledger) { print("DisplayCheck \(check.id) \(route.rawValue) \(String(decoding: data, as: UTF8.self))") }
        }
        last = (check.title, run)
        self.run = run
    }
}

struct LedgerView: View {
    @ObservedObject var run: PatternRun

    var body: some View {
        if let error = run.error { Text(error) }
        LabeledContent("経路", value: run.route == .metal ? "アプリ描画" : "ビデオ出力")
        if let status = run.status {
            LabeledContent("表示モード", value: status.modeSwitch.label)
            LabeledContent("コンテンツマッチ", value: status.criteriaMatchingEnabled ? "オン" : "オフ")
            LabeledContent("HDR再生の対象", value: status.eligibleForHDRPlayback ? "はい" : "いいえ")
            LabeledContent("EDRヘッドルーム", value: String(format: "現在 %.2f / 最大 %.2f", status.edrHeadroom["current"] ?? 0,
                                                       status.edrHeadroom["potential"] ?? 0))
            LabeledContent("描画解像度", value: status.drawableSize.map(String.init).joined(separator: "×"))
            if let headroom = status.headroom { LabeledContent("contentsHeadroom", value: String(format: "%.2f", headroom)) }
        }
        if run.phase == .finished {
            let ledger = run.ledger
            LabeledContent("提示したフレーム", value: "\(ledger.framesPresented)")
            LabeledContent("提示時刻なし", value: "\(ledger.framesWithoutTime)")
            LabeledContent("周期のずれ（10%超）", value: "\(ledger.irregular.count)")
            LabeledContent("意図的に抜いた番号", value: ledger.skipped.isEmpty ? "なし" : ledger.skipped.map(String.init).joined(separator: ", "))
            if let dropped = ledger.videoDropped { LabeledContent("ビデオの落ちフレーム", value: "\(dropped)") }
            LabeledContent("最後まで再生", value: ledger.completed ? "はい" : "いいえ（中断）")
        }
    }
}

extension ModeSwitch {
    var label: String {
        switch self {
        case .switched: return "切り替えた"
        case .notNeeded: return "切り替えなし"
        case .disabledByUser: return "設定でマッチがオフ"
        case .timedOut: return "切替が終わらない"
        }
    }
}
