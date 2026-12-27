import AVFoundation

/// A test signal for one loudspeaker, written as a media file that the Apple TV plays.
public struct StimulusFile: Sendable {
    /// What the receiver gets. Lossless 7.1 cannot carry height channels; Apple's own spatial format can, and tvOS turns it into Dolby Atmos.
    public enum Format: String, CaseIterable, Sendable {
        case stereo, multiCh, dolbyAtmos

        /// Loudspeakers in the order of the file's channels.
        public var channels: [String] {
            switch self {
            case .stereo: return ["FL", "FR"]
            case .multiCh: return ["FL", "FR", "C", "LFE", "SBL", "SBR", "SL", "SR"]
            case .dolbyAtmos: return ["FL", "FR", "C", "LFE", "SL", "SR", "SBL", "SBR", "TFL", "TFR", "TRL", "TRR"]
            }
        }

        fileprivate var settings: [String: Any] {
            let tag: AudioChannelLayoutTag
            switch self {
            case .stereo: tag = kAudioChannelLayoutTag_Stereo
            case .multiCh: tag = kAudioChannelLayoutTag_WAVE_7_1
            case .dolbyAtmos: tag = kAudioChannelLayoutTag_Atmos_7_1_4
            }
            var layout = AudioChannelLayout()
            layout.mChannelLayoutTag = tag
            let codec: [String: Any] = self == .dolbyAtmos
                // Below 256 kbit/s per channel the coding error comes closer than 80 dB.
                ? [AVFormatIDKey: kAudioFormatAPAC, AVEncoderBitRateKey: channels.count * 256_000]
                : [AVFormatIDKey: kAudioFormatFLAC, AVEncoderBitDepthHintKey: 24]
            return codec.merging([
                AVNumberOfChannelsKey: channels.count,
                AVChannelLayoutKey: Data(bytes: &layout, count: MemoryLayout<AudioChannelLayout>.offset(of: \.mChannelDescriptions)!),
            ]) { $1 }
        }
    }

    public enum Signal: String, Sendable {
        /// Timing markers around one exponential sweep, with silence before and after it.
        case sweep
        /// Pink noise between the sweep's limits at `amplitudeDBFS` RMS, made to be repeated without a seam.
        case noise
    }

    public var speaker: String
    public var format: Format
    public var signal: Signal
    /// The loudspeaker that plays the timing markers. The same one in every file makes arrival times comparable.
    public var reference: String
    public var sweep: SweepConfiguration

    public init(speaker: String, format: Format, signal: Signal = .sweep, reference: String? = nil, sweep: SweepConfiguration = SweepConfiguration()) {
        self.speaker = speaker
        self.format = format
        self.signal = signal
        self.reference = reference ?? speaker
        self.sweep = sweep
    }

    /// Samples per loudspeaker. Every other channel is silent.
    public func samples() throws -> [String: [Float]] {
        guard format.channels.contains(speaker), format.channels.contains(reference) else { throw AcousticError.invalid("\(speaker)はこの形式では鳴らせません") }
        // Apple's spatial format low-passes and shifts the LFE channel.
        guard format != .dolbyAtmos || speaker != "LFE" else { throw AcousticError.invalid("LFEはマルチチャンネルPCMで測ります") }
        if signal == .noise { return [speaker: try pinkNoise()] }
        let parts = try Stimulus(sweep), lead = Int(Self.silence * sweep.sampleRate)
        var swept = [Float](repeating: 0, count: parts.samples.count + 2 * lead), markers = swept
        for (i, value) in parts.sweep.enumerated() { swept[lead + parts.sweepStart + i] = Float(value) }
        for start in [parts.firstMarker, parts.lastMarker] { for (i, value) in parts.marker.enumerated() { markers[lead + start + i] = Float(value) } }
        return reference == speaker ? [speaker: zip(swept, markers).map(+)] : [speaker: swept, reference: markers]
    }

    /// Seconds around the sweep. A receiver mutes for a moment while it takes on a new format, and goes back to idle when the file ends.
    public static let silence = 2.0

    /// The noise repeats after this many samples, so a spectrum over one period does not fluctuate.
    public static let noisePeriod = 32_768

    private func pinkNoise() throws -> [Float] {
        try sweep.validate()
        // Peaks of the noise are about 12 dB above its RMS level.
        guard sweep.amplitudeDBFS <= -20 else { throw AcousticError.invalid("ノイズは−20 dBFS以下にしてください") }
        let n = Self.noisePeriod
        var spectrum = Spectrum(real: [Double](repeating: 0, count: n), imaginary: [Double](repeating: 0, count: n)), power = 0.0
        var random: UInt64 = 1
        for k in 1..<n / 2 where (sweep.startHz...sweep.endHz).contains(Double(k) * sweep.sampleRate / Double(n)) {
            random = random &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            let phase = 2 * Double.pi * Double(random >> 32) / 4_294_967_296, size = 1 / Double(k).squareRoot()
            spectrum.real[k] = size * cos(phase); spectrum.imaginary[k] = size * sin(phase)
            spectrum.real[n - k] = spectrum.real[k]; spectrum.imaginary[n - k] = -spectrum.imaginary[k]
            power += 2 * size * size
        }
        let gain = pow(10, sweep.amplitudeDBFS / 20) * Double(n) / power.squareRoot()
        let period = FFT.inverse(spectrum).map { Float($0 * gain) }
        return Array((0..<16).map { _ in period }.joined())
    }

    /// Writes an MP4 file.
    public func write(to url: URL) throws {
        let signals = try samples(), frames = signals[speaker]?.count ?? 0
        let file = try AVAudioFile(forWriting: url, settings: format.settings.merging([AVSampleRateKey: sweep.sampleRate]) { $1 }, commonFormat: .pcmFormatFloat32, interleaved: false)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(frames)), let data = buffer.floatChannelData else {
            throw AcousticError.invalid("テスト信号を作るメモリがありません")
        }
        buffer.frameLength = AVAudioFrameCount(frames)
        for (i, channel) in format.channels.enumerated() {
            if let signal = signals[channel] { data[i].update(from: signal, count: frames) } else { data[i].update(repeating: 0, count: frames) }
        }
        try file.write(from: buffer) // The file is complete once `file` is gone.
    }
}
