import AVFoundation
import AcousticTransport
import UIKit

/// The microphone as a measuring input. In measurement mode iOS leaves out its level control, filters and voice processing.
@MainActor final class Microphone {
    static let shared = Microphone()

    /// What has been recorded and not fetched yet. The audio thread writes, the main thread takes.
    private final class Tape: @unchecked Sendable {
        private let lock = NSLock()
        private var samples: [Float] = []
        private var next: AVAudioFramePosition?
        private var reason: String?
        private let channel: Int
        init(channel: Int) { self.channel = channel }

        func append(_ buffer: AVReadOnlyAudioPCMBuffer, at time: AVAudioTime) {
            guard case .float(let data) = buffer.channelData(channel) else { return }
            lock.withLock {
                guard reason == nil else { return }
                if time.isSampleTimeValid {
                    if let next, time.sampleTime != next { reason = "録音が途切れました"; return }
                    next = time.sampleTime + AVAudioFramePosition(buffer.frameLength)
                }
                // Nobody has fetched anything for two minutes.
                guard samples.count < 48_000 * 120 else { reason = "録音を受け取る画面が応答しません"; return }
                data.withUnsafeBufferPointer { samples.append(contentsOf: $0) }
            }
        }

        func fail(_ text: String) { lock.withLock { reason = reason ?? text } }

        func take() -> (samples: Data, fault: String?) {
            lock.withLock {
                defer { samples = [] }
                return (samples.withUnsafeBytes { Data($0) }, reason)
            }
        }
    }

    private var engine: AVAudioEngine?
    private var tape: Tape?
    private var observers: [NSObjectProtocol] = []

    /// Every connected input. The iPhone's own microphones are listed one by one. Asks for no permission, because the screen calls it all the time.
    func inputs() async throws -> [[String: Any]] {
        try prepare()
        return (AVAudioSession.sharedInstance().availableInputs ?? []).flatMap { port -> [[String: Any]] in
            let kind = port.portType == .builtInMic ? "builtin" : port.portType == .usbAudio ? "usb" : "other"
            guard let sources = port.dataSources, sources.count > 1 else {
                return [["id": port.uid, "name": port.portName, "kind": kind, "channels": port.channels?.count ?? 1]]
            }
            return sources.map { ["id": "\(port.uid)|\($0.dataSourceID)", "name": "\(port.portName)（\($0.dataSourceName)）", "kind": kind, "channels": 1] }
        }
    }

    private func prepare() throws {
        guard engine == nil else { return }
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement)
        try session.setPreferredSampleRate(48_000)
    }

    /// Starts recording one channel. An empty `id` takes the input iOS would choose.
    func start(input id: String, channel: Int) async throws -> [String: Any] {
        stop()
        guard await AVAudioApplication.requestRecordPermission() else { throw TransportError.message("マイクの使用が許可されていません。「設定」でこのアプリにマイクを許可してください") }
        try prepare()
        let session = AVAudioSession.sharedInstance()
        let parts = id.split(separator: "|", maxSplits: 1).map(String.init)
        if let uid = parts.first {
            guard let port = session.availableInputs?.first(where: { $0.uid == uid }) else { throw TransportError.message("選んだマイクがつながっていません") }
            try session.setPreferredInput(port)
            if parts.count > 1, let source = port.dataSources?.first(where: { "\($0.dataSourceID)" == parts[1] }) {
                if source.supportedPolarPatterns?.contains(.omnidirectional) == true { try source.setPreferredPolarPattern(.omnidirectional) }
                try port.setPreferredDataSource(source)
            }
        }
        try session.setActive(true)
        // What another app was playing goes on if this fails.
        defer { if self.engine == nil { try? session.setActive(false, options: .notifyOthersOnDeactivation) } }
        try session.setPreferredInputNumberOfChannels(min(max(channel, 1), session.maximumInputNumberOfChannels))
        let engine = AVAudioEngine(), node = engine.inputNode, format = node.outputFormat(forBus: 0)
        guard format.sampleRate == 48_000 || format.sampleRate == 44_100 else { throw TransportError.message("この入力は48 kHzで録音できません") }
        guard channel >= 1, channel <= Int(format.channelCount) else { throw TransportError.message("この入力のチャンネルは\(format.channelCount)までです") }
        let tape = Tape(channel: channel - 1)
        try node.installAudioTap(onBus: 0, bufferSize: 4_800, format: format) { buffer, time in tape.append(buffer, at: time) }
        try engine.start()
        self.engine = engine
        self.tape = tape
        // The screen would otherwise lock in the middle of a run.
        UIApplication.shared.isIdleTimerDisabled = true
        let port = session.currentRoute.inputs.first
        watch(engine, input: port?.uid)
        var info: [String: Any] = ["name": port.map { [$0.portName, $0.selectedDataSource.map { "（\($0.dataSourceName)）" } ?? ""].joined() } ?? "マイク",
                                   "kind": port?.portType == .builtInMic ? "builtin" : port?.portType == .usbAudio ? "usb" : "other",
                                   "channels": Int(format.channelCount), "sampleRate": format.sampleRate]
        if session.isInputGainSettable { info["gain"] = Double(session.inputGain) }
        return info
    }

    private func watch(_ engine: AVAudioEngine, input uid: String?) {
        let center = NotificationCenter.default
        func fail(on name: Notification.Name, _ text: String, unless ignored: @escaping @MainActor () -> Bool = { false }) {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { if !ignored() { self?.tape?.fail(text) } }
            })
        }
        fail(on: AVAudioSession.interruptionNotification, "ほかのアプリや着信で録音が中断されました")
        fail(on: AVAudioSession.mediaServicesWereResetNotification, "iPhoneの音声機能が再起動しました")
        fail(on: AVAudioSession.routeChangeNotification, "マイクが変わりました") { AVAudioSession.sharedInstance().currentRoute.inputs.first?.uid == uid }
        // The engine stops by itself when the input gets another sample rate or number of channels.
        fail(on: .AVAudioEngineConfigurationChange, "マイクの設定が変わったため録音が止まりました") { [weak engine] in engine?.isRunning == true }
        fail(on: UIApplication.didEnterBackgroundNotification, "アプリを離れたため録音を止めました")
    }

    /// The samples since the last call as little-endian 32-bit floats, and why recording ended if it did.
    func read() throws -> [String: Any] {
        guard let tape else { throw TransportError.message("録音していません") }
        let (samples, fault) = tape.take()
        return fault.map { ["samples": samples.base64EncodedString(), "fault": $0] } ?? ["samples": samples.base64EncodedString()]
    }

    func stop() {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers = []
        guard let engine else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        self.engine = nil
        tape = nil
        UIApplication.shared.isIdleTimerDisabled = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
