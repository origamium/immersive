import AVFoundation
import DisplayCore
import ImageIO
import UIKit
import Vision

/// What this iPhone's camera can do for Display Lab, read from the device.
struct CameraCapabilities: Codable, Equatable {
    var model: String
    var lens: String
    var rawFormat: String?
    var maxBracket: Int
    var exposureRange: [Double]
    var isoRange: [Double]
    var highSpeed: [String]
}

/// Black and white photosite levels used to linearise RAW values.
struct SensorLevels: Codable, Equatable {
    var black: Double
    var white: Double
    /// "DNG" or "ダークフレーム".
    var source: String
}

struct CameraError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

/// One Bayer RAW photo kept until its bracket is complete.
struct RawShot {
    let buffer: CVPixelBuffer
    let exposure: Double
    let iso: Double
    let greenParity: Int
    let codes: [DetectedCode]
}

/// Fixed-lens camera with manual exposure. Photometry uses Bayer RAW only; processed frames serve QR timing.
final class DisplayCamera: NSObject, ObservableObject, @unchecked Sendable {
    enum Mode { case still, highSpeed }

    let session = AVCaptureSession()
    @MainActor @Published private(set) var capabilities: CameraCapabilities?
    @MainActor @Published private(set) var levels: SensorLevels?
    @MainActor @Published private(set) var locked = false
    @MainActor @Published private(set) var running = false

    private let queue = DispatchQueue(label: "display.camera")
    private var device: AVCaptureDevice?
    private let photo = AVCapturePhotoOutput()
    private let movie = AVCaptureMovieFileOutput()
    private var mode: Mode?
    private var delegates: [NSObject] = []

    static var authorized: Bool { AVCaptureDevice.authorizationStatus(for: .video) == .authorized }

    static func requestAccess() async -> Bool {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return true
        case .notDetermined: return await AVCaptureDevice.requestAccess(for: .video)
        default: return false
        }
    }

    /// Starts the back wide camera. Virtual multi-camera devices are never used: they switch lenses and refuse Bayer RAW.
    func start(_ mode: Mode) async throws {
        try await perform { [self] in
            guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else {
                throw CameraError("背面の広角カメラが見つかりません")
            }
            self.device = device
            session.beginConfiguration()
            defer { session.commitConfiguration() }
            session.inputs.forEach(session.removeInput)
            session.outputs.forEach(session.removeOutput)
            let input = try AVCaptureDeviceInput(device: device)
            guard session.canAddInput(input) else { throw CameraError("カメラを使えません") }
            session.addInput(input)
            switch mode {
            case .still:
                session.sessionPreset = .photo
                guard session.canAddOutput(photo) else { throw CameraError("写真出力を使えません") }
                session.addOutput(photo)
            case .highSpeed:
                session.sessionPreset = .inputPriority
                guard let format = DisplayCamera.highSpeedFormat(device) else { throw CameraError("240 fpsの形式がありません") }
                guard session.canAddOutput(movie) else { throw CameraError("動画出力を使えません") }
                session.addOutput(movie)
                try device.lockForConfiguration()
                device.activeFormat = format
                device.activeVideoMinFrameDuration = CMTime(value: 1, timescale: 240)
                device.activeVideoMaxFrameDuration = CMTime(value: 1, timescale: 240)
                device.unlockForConfiguration()
                if let connection = movie.connection(with: .video), connection.isVideoStabilizationSupported {
                    connection.preferredVideoStabilizationMode = .off
                }
            }
            try device.lockForConfiguration()
            device.automaticallyAdjustsVideoHDREnabled = false
            if device.activeFormat.isVideoHDRSupported { device.isVideoHDREnabled = false }
            device.videoZoomFactor = 1
            device.unlockForConfiguration()
            self.mode = mode
        }
        queue.async { [session] in session.startRunning() }
        let capabilities = await read { [self] in self.readCapabilities() }
        await MainActor.run {
            self.capabilities = capabilities
            self.running = true
            self.locked = false
        }
    }

    func stop() {
        queue.async { [session] in session.stopRunning() }
        Task { @MainActor in running = false; locked = false }
    }

    /// Focuses once at the centre, then locks focus and white balance.
    func lock() async throws {
        guard let device else { throw CameraError("カメラが動いていません") }
        try await perform {
            try device.lockForConfiguration()
            if device.isFocusPointOfInterestSupported { device.focusPointOfInterest = CGPoint(x: 0.5, y: 0.5) }
            if device.isFocusModeSupported(.autoFocus) { device.focusMode = .autoFocus }
            device.unlockForConfiguration()
        }
        for _ in 0..<30 {
            try await Task.sleep(for: .milliseconds(100))
            if !device.isAdjustingFocus { break }
        }
        try await perform {
            try device.lockForConfiguration()
            defer { device.unlockForConfiguration() }
            if device.isLockingFocusWithCustomLensPositionSupported {
                device.setFocusModeLocked(lensPosition: device.lensPosition, completionHandler: nil)
            } else if device.isFocusModeSupported(.locked) {
                device.focusMode = .locked
            }
            if device.isWhiteBalanceModeSupported(.locked) {
                var gains = device.deviceWhiteBalanceGains
                let maximum = device.maxWhiteBalanceGain
                gains.redGain = min(max(gains.redGain, 1), maximum)
                gains.greenGain = min(max(gains.greenGain, 1), maximum)
                gains.blueGain = min(max(gains.blueGain, 1), maximum)
                device.setWhiteBalanceModeLocked(with: gains, completionHandler: nil)
            }
        }
        await MainActor.run { locked = true }
    }

    /// Exposure durations for a bracket: doubling steps clamped to the active format.
    func durations(around centre: Double?, count: Int = 4) -> [Double] {
        guard let device else { return [] }
        let minimum = max(device.activeFormat.minExposureDuration.seconds, 1.0 / 32000), maximum = min(device.activeFormat.maxExposureDuration.seconds, 1.0 / 15)
        var all: [Double] = []
        var d = minimum
        while d <= maximum * 1.0001 { all.append(d); d *= 2 }
        guard let centre, let index = all.indices.min(by: { abs(log(all[$0] / centre)) < abs(log(all[$1] / centre)) }) else { return all }
        let start = min(max(index - count + 2, 0), max(all.count - count, 0))
        return Array(all[start..<min(start + count, all.count)])
    }

    // MARK: Still

    /// Captures Bayer RAW photos at the given durations and minimum ISO. Shots keep their buffers until released.
    func bracket(durations: [Double]) async throws -> [RawShot] {
        guard let device, mode == .still else { throw CameraError("静止画モードではありません") }
        guard let raw = photo.availableRawPhotoPixelFormatTypes.first(where: { AVCapturePhotoOutput.isBayerRAWPixelFormat($0) }) else {
            throw CameraError("Bayer RAWで撮影できません")
        }
        let iso = device.activeFormat.minISO
        let chunk = max(photo.maxBracketedCapturePhotoCount, 1)
        let needLevels = await MainActor.run { levels == nil }
        var shots: [RawShot] = []
        var index = 0
        while index < durations.count {
            let part = Array(durations[index..<min(index + chunk, durations.count)])
            index += part.count
            let settings = part.map {
                AVCaptureManualExposureBracketedStillImageSettings.manualExposureSettings(
                    exposureDuration: CMTime(seconds: $0, preferredTimescale: 1_000_000_000), iso: iso)
            }
            let bracket = AVCapturePhotoBracketSettings(rawPixelFormatType: raw, processedFormat: nil, bracketedSettings: settings)
            let result: ([RawShot], SensorLevels?) = try await withCheckedThrowingContinuation { continuation in
                let delegate = BracketDelegate(needLevels: needLevels && shots.isEmpty, continuation: continuation)
                queue.async { [self] in
                    delegates.append(delegate)
                    photo.capturePhoto(with: bracket, delegate: delegate)
                }
            }
            queue.async { [self] in delegates.removeAll { ($0 as? BracketDelegate)?.done == true } }
            shots += result.0
            if let found = result.1 { await MainActor.run { if levels == nil { levels = found } } }
        }
        return shots
    }

    /// Measures the black level with the lens covered. White is the 14-bit container maximum.
    func measureDarkFrame() async throws {
        let shots = try await bracket(durations: [1.0 / 60])
        guard let shot = shots.first else { throw CameraError("撮影できませんでした") }
        let black = DisplayCamera.withFrame(shot, levels: SensorLevels(black: 0, white: 16383, source: "")) { frame -> Double in
            var values: [Double] = []
            for i in 0..<2000 {
                let x = Double(frame.width) * Double(i % 50 + 1) / 51, y = Double(frame.height) * Double(i / 50 + 1) / 41
                if let v = frame.green(at: Point2(x, y)) { values.append(Double(v)) }
            }
            return Statistics.median(values) ?? 0
        }
        await MainActor.run { levels = SensorLevels(black: black, white: 16383, source: "ダークフレーム") }
    }

    /// Lets `body` read a shot's photosites as a BayerFrame.
    static func withFrame<T>(_ shot: RawShot, levels: SensorLevels, _ body: (BayerFrame) -> T) -> T {
        let buffer = shot.buffer
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        let width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer)
        let stride = CVPixelBufferGetBytesPerRow(buffer) / 2
        let base = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt16.self)
        let frame = BayerFrame(width: width, height: height, rowStride: stride, greenParity: shot.greenParity,
                               black: levels.black, white: levels.white,
                               pixels: UnsafeBufferPointer(start: base, count: stride * height))
        return body(frame)
    }

    static func greenParity(_ format: OSType) -> Int? {
        switch format {
        case kCVPixelFormatType_14Bayer_GRBG, kCVPixelFormatType_14Bayer_GBRG: return 0
        case kCVPixelFormatType_14Bayer_RGGB, kCVPixelFormatType_14Bayer_BGGR: return 1
        default: return nil
        }
    }

    /// QR codes in a RAW shot, corners in sensor pixels.
    static func detect(_ frame: BayerFrame) -> [DetectedCode] {
        let preview = frame.preview()
        guard let provider = CGDataProvider(data: Data(preview.pixels) as CFData),
              let image = CGImage(width: preview.width, height: preview.height, bitsPerComponent: 8, bitsPerPixel: 8,
                                  bytesPerRow: preview.width, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGBitmapInfo(),
                                  provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent) else { return [] }
        return detect(VNImageRequestHandler(cgImage: image), width: Double(preview.width), height: Double(preview.height),
                      scale: Double(preview.scale))
    }

    static func detect(_ handler: VNImageRequestHandler, width: Double, height: Double, scale: Double) -> [DetectedCode] {
        let request = VNDetectBarcodesRequest()
        request.symbologies = [.qr]
        guard (try? handler.perform([request])) != nil else { return [] }
        return (request.results ?? []).compactMap { o in
            guard let payload = o.payloadStringValue else { return nil }
            let corners = [o.topLeft, o.topRight, o.bottomRight, o.bottomLeft].map {
                Point2(Double($0.x) * width * scale, (1 - Double($0.y)) * height * scale)
            }
            return DetectedCode(payload: payload, corners: corners)
        }
    }

    // MARK: High speed

    static func highSpeedFormat(_ device: AVCaptureDevice) -> AVCaptureDevice.Format? {
        device.formats.filter { format in
            format.videoSupportedFrameRateRanges.contains { $0.maxFrameRate >= 240 }
        }.max { a, b in
            let da = CMVideoFormatDescriptionGetDimensions(a.formatDescription), db = CMVideoFormatDescriptionGetDimensions(b.formatDescription)
            return Int(da.width) * Int(da.height) < Int(db.width) * Int(db.height)
        }
    }

    /// Records at 240 fps with an exposure of 1/480 s or shorter, keeping the auto-exposure brightness.
    func record(seconds: Double) async throws -> URL {
        guard let device, mode == .highSpeed else { throw CameraError("高速度モードではありません") }
        try await perform {
            try device.lockForConfiguration()
            device.exposureMode = .continuousAutoExposure
            device.unlockForConfiguration()
        }
        try await Task.sleep(for: .seconds(1))
        try await perform {
            try device.lockForConfiguration()
            defer { device.unlockForConfiguration() }
            let format = device.activeFormat
            let duration = max(min(1.0 / 480, format.maxExposureDuration.seconds), format.minExposureDuration.seconds)
            let iso = min(max(device.iso * Float(device.exposureDuration.seconds / duration), format.minISO), format.maxISO)
            device.setExposureModeCustom(duration: CMTime(seconds: duration, preferredTimescale: 1_000_000_000), iso: iso, completionHandler: nil)
        }
        try await Task.sleep(for: .milliseconds(300))
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("displaylab-\(UUID().uuidString).mov")
        return try await withCheckedThrowingContinuation { continuation in
            let delegate = RecordingDelegate(continuation: continuation)
            queue.async { [self] in
                delegates.append(delegate)
                movie.startRecording(to: url, recordingDelegate: delegate)
                queue.asyncAfter(deadline: .now() + seconds) { [movie] in movie.stopRecording() }
            }
        }
    }

    /// Decodes frame tiles in every recorded frame. Deletes the recording afterwards.
    static func analyzeFrames(url: URL, session: String, progress: @escaping @Sendable (Double) -> Void) async throws -> [FrameObservation] {
        defer { try? FileManager.default.removeItem(at: url) }
        let asset = AVURLAsset(url: url)
        guard let track = try await asset.loadTracks(withMediaType: .video).first else { throw CameraError("動画がありません") }
        let duration = try await asset.load(.duration).seconds
        let reader = try AVAssetReader(asset: asset)
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
        ])
        output.alwaysCopiesSampleData = false
        reader.add(output)
        guard reader.startReading() else { throw reader.error ?? CameraError("動画を読めません") }
        var results: [FrameObservation] = []
        var batch: [(Double, CVPixelBuffer)] = []
        func flush() {
            var out = [FrameObservation?](repeating: nil, count: batch.count)
            out.withUnsafeMutableBufferPointer { slots in
                DispatchQueue.concurrentPerform(iterations: batch.count) { i in
                    let (time, buffer) = batch[i]
                    let codes = detect(VNImageRequestHandler(cvPixelBuffer: buffer), width: 1, height: 1, scale: 1)
                    let counters = codes.compactMap { code -> Int? in
                        if case let .frame(s, n)? = Marker(payload: code.payload), s == session { return n }
                        return nil
                    }
                    slots[i] = FrameObservation(time: time, maxCounter: counters.max(), decodedTiles: counters.count)
                }
            }
            results += out.compactMap { $0 }
            batch.removeAll(keepingCapacity: true)
        }
        while let sample = output.copyNextSampleBuffer() {
            guard let buffer = CMSampleBufferGetImageBuffer(sample) else { continue }
            let time = CMSampleBufferGetPresentationTimeStamp(sample).seconds
            batch.append((time, buffer))
            if batch.count == 32 {
                flush()
                progress(duration > 0 ? min(time / duration, 1) : 0)
            }
        }
        flush()
        guard reader.status == .completed else { throw reader.error ?? CameraError("動画の読み取りが中断しました") }
        return results.sorted { $0.time < $1.time }
    }

    // MARK: Helpers

    private func readCapabilities() -> CameraCapabilities? {
        guard let device else { return nil }
        let raw = photo.availableRawPhotoPixelFormatTypes.first(where: { AVCapturePhotoOutput.isBayerRAWPixelFormat($0) })
        let format = device.activeFormat
        let high = device.formats.filter { $0.videoSupportedFrameRateRanges.contains { $0.maxFrameRate >= 240 } }.map { f -> String in
            let d = CMVideoFormatDescriptionGetDimensions(f.formatDescription)
            return "\(d.width)×\(d.height) \(Int(f.videoSupportedFrameRateRanges.map(\.maxFrameRate).max() ?? 0)) fps"
        }
        return CameraCapabilities(
            model: UIDevice.current.model + " " + UIDevice.current.systemVersion, lens: device.localizedName,
            rawFormat: raw.map(DisplayCamera.fourCC), maxBracket: photo.maxBracketedCapturePhotoCount,
            exposureRange: [format.minExposureDuration.seconds, format.maxExposureDuration.seconds],
            isoRange: [Double(format.minISO), Double(format.maxISO)], highSpeed: Array(Set(high)).sorted())
    }

    static func fourCC(_ value: OSType) -> String {
        String(bytes: [24, 16, 8, 0].map { UInt8((value >> $0) & 0xff) }, encoding: .ascii) ?? "\(value)"
    }

    private func perform<T>(_ body: @escaping () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { continuation in
            queue.async { continuation.resume(with: Result { try body() }) }
        }
    }

    private func read<T>(_ body: @escaping () -> T) async -> T {
        await withCheckedContinuation { continuation in queue.async { continuation.resume(returning: body()) } }
    }
}

private final class BracketDelegate: NSObject, AVCapturePhotoCaptureDelegate {
    private let needLevels: Bool
    private var continuation: CheckedContinuation<([RawShot], SensorLevels?), Error>?
    private var shots: [RawShot] = []
    private var levels: SensorLevels?
    private var failure: Error?
    private(set) var done = false

    init(needLevels: Bool, continuation: CheckedContinuation<([RawShot], SensorLevels?), Error>) {
        self.needLevels = needLevels
        self.continuation = continuation
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
        if let error { failure = error; return }
        guard let buffer = photo.pixelBuffer, let parity = DisplayCamera.greenParity(CVPixelBufferGetPixelFormatType(buffer)) else {
            failure = CameraError("対応していないRAW形式です")
            return
        }
        if needLevels, levels == nil { levels = BracketDelegate.dngLevels(photo) }
        let exif = photo.metadata[kCGImagePropertyExifDictionary as String] as? [String: Any]
        let requested = photo.bracketSettings as? AVCaptureManualExposureBracketedStillImageSettings
        let exposure = exif?[kCGImagePropertyExifExposureTime as String] as? Double ?? requested?.exposureDuration.seconds ?? 0
        let iso = (exif?[kCGImagePropertyExifISOSpeedRatings as String] as? [Double])?.first ?? Double(requested?.iso ?? 0)
        let shot = RawShot(buffer: buffer, exposure: exposure, iso: iso, greenParity: parity, codes: [])
        let codes = DisplayCamera.withFrame(shot, levels: levels ?? SensorLevels(black: 0, white: 16383, source: ""), DisplayCamera.detect)
        shots.append(RawShot(buffer: buffer, exposure: exposure, iso: iso, greenParity: parity, codes: codes))
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishCaptureFor resolvedSettings: AVCaptureResolvedPhotoSettings, error: Error?) {
        done = true
        if let failure = error ?? failure, shots.isEmpty {
            continuation?.resume(throwing: failure)
        } else {
            continuation?.resume(returning: (shots, levels))
        }
        continuation = nil
    }

    static func dngLevels(_ photo: AVCapturePhoto) -> SensorLevels? {
        guard let data = photo.fileDataRepresentation(), let source = CGImageSourceCreateWithData(data as CFData, nil),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any],
              let dng = properties[kCGImagePropertyDNGDictionary as String] as? [String: Any] else { return nil }
        func value(_ key: CFString) -> Double? {
            if let n = dng[key as String] as? Double { return n }
            if let a = dng[key as String] as? [Double], !a.isEmpty { return a.reduce(0, +) / Double(a.count) }
            return nil
        }
        guard let black = value(kCGImagePropertyDNGBlackLevel), let white = value(kCGImagePropertyDNGWhiteLevel), white > black else { return nil }
        return SensorLevels(black: black, white: white, source: "DNG")
    }
}

private final class RecordingDelegate: NSObject, AVCaptureFileOutputRecordingDelegate {
    private var continuation: CheckedContinuation<URL, Error>?

    init(continuation: CheckedContinuation<URL, Error>) { self.continuation = continuation }

    func fileOutput(_ output: AVCaptureFileOutput, didFinishRecordingTo url: URL, from connections: [AVCaptureConnection], error: Error?) {
        // Stopping on request reports success with a nil error; other stops carry a reason.
        if let error, (error as NSError).userInfo[AVErrorRecordingSuccessfullyFinishedKey] as? Bool != true {
            continuation?.resume(throwing: error)
        } else {
            continuation?.resume(returning: url)
        }
        continuation = nil
    }
}

// MARK: - Reduction of RAW shots

enum StillReduction {
    struct Output {
        var step: Int?
        var patches: [PatchObservation] = []
        var registrationError: Double?
        var reason: String?
    }

    /// Registers the bracket on its best-decoded shot and samples the probe of that step in every shot.
    static func reduce(_ shots: [RawShot], prepared: PreparedProgram, levels: SensorLevels) -> Output {
        let session = prepared.program.session
        let registrations = shots.compactMap { Registration.register(session: session, codes: $0.codes) }
        guard let best = registrations.min(by: { $0.error < $1.error }) else {
            return Output(reason: "アンカーを4つとも読めませんでした")
        }
        guard Set(registrations.map(\.step)).count == 1 else {
            return Output(reason: "撮影中にステップが変わりました")
        }
        var output = Output(step: best.step, registrationError: best.error)
        guard let step = prepared.program.step(id: best.step), let probe = step.probe,
              let placement = prepared.probePlacement(step: step), let matrix = prepared.matrix(.probe(k: probe.k)) else {
            output.reason = "このステップにはプローブがありません"
            return output
        }
        let payload = Marker.probe(k: probe.k).payload
        for shot in shots {
            let patch = DisplayCamera.withFrame(shot, levels: levels) { frame -> PatchObservation? in
                guard let samples = Sampler.modules(frame: frame, homography: best.homography, placement: placement, matrix: matrix)
                else { return nil }
                let banding = Banding.coefficient(Sampler.quietStrip(frame: frame, homography: best.homography, placement: placement))
                return PatchObservation(step: best.step, exposureSeconds: shot.exposure, iso: shot.iso, samples: samples,
                                        decoded: shot.codes.contains { $0.payload == payload }, banding: banding)
            }
            if let patch { output.patches.append(patch) }
        }
        if output.patches.isEmpty { output.reason = "プローブが画角の外にあります" }
        return output
    }
}
