import Foundation

/// What is playing, in the receiver's own words. nil is anything it does not report.
public struct ReceiverSignal: Equatable, Sendable {
    /// "Dolby Atmos", "IMAX DTS", "PCM". nil without a signal.
    public var format: String?
    /// The stream that carries the format, when the receiver names it ("TrueHD").
    public var carrier: String?
    public var sampleRate: String?
    /// "5.1" or "7.1.4". Atmos objects are not counted: the receiver does not report them.
    public var channels: String?
    public var soundMode: String?
    public var video: String?
}

/// One position of the 5 × 4 channel display on the receiver.
public struct ReceiverCell: Equatable, Sendable {
    public let name: String
    /// The channel is in the signal, or the speaker is playing.
    public let active: Bool
}

extension ReceiverState {
    private static let heights: Set = ["FHL", "FHR", "FDL", "FDR", "TFL", "TFR", "TML", "TMR", "TRL", "TRR", "RHL", "RHR", "SDL", "SDR", "BDL", "BDR", "SHL", "SHR", "TS", "CH"]

    public var signal: ReceiverSignal {
        func text(_ method: String, _ name: String) -> String? {
            guard let value = details[method]?[name]?.value.trimmingCharacters(in: .whitespaces), !value.isEmpty, value != "Unknown", value != "---" else { return nil }
            return value
        }
        let parts = text("get_audio_info", "signal")?.components(separatedBy: " - ").map { $0.trimmingCharacters(in: .whitespaces) } ?? []
        let present = parts.isEmpty ? [] : inputSignal.filter { $0.control == 2 && $0.name != "EXT" }.map(\.name)
        let bass = present.filter { $0 == "LFE" }.count, high = present.filter(Self.heights.contains).count
        return ReceiverSignal(format: parts.first, carrier: parts.count > 1 ? parts[1] : nil, sampleRate: parts.isEmpty ? nil : text("get_audio_info", "fs"),
                              channels: present.isEmpty ? nil : "\(present.count - bass - high).\(bass)" + (high > 0 ? ".\(high)" : ""),
                              soundMode: text("get_audio_info", "sound") ?? surround, video: text("get_video_info", "hdmisigin"))
    }

    /// Rows of the receiver's display for `get_input_signal` or `get_active_speaker`. nil is an empty position.
    public func grid(_ method: String) -> [[ReceiverCell?]] {
        let cells = details[method] ?? [:]
        return (1...4).map { row in
            "abcde".map { column in
                guard let cell = cells.first(where: { $0.key.hasSuffix("\(column)\(row)") })?.value, !cell.value.isEmpty, cell.control != 0 else { return nil }
                return ReceiverCell(name: cell.value, active: cell.control == 2)
            }
        }
    }
}
