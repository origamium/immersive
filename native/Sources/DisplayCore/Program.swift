import Foundation

/// A low-contrast QR whose two levels probe one part of the response.
public struct Probe: Codable, Equatable, Sendable {
    public var k: Int
    public var dark: Int
    public var light: Int

    public init(k: Int, dark: Int, light: Int) {
        self.k = k
        self.dark = dark
        self.light = light
    }
}

public enum Step: Codable, Equatable, Sendable {
    /// Anchors only. Alignment and settling.
    case anchor(id: Int, dwellMs: Int)
    /// Full black without anchors. Floor measurement.
    case black(id: Int, dwellMs: Int)
    /// `window` is a fraction of the screen area. Outside the window is `background`, inside is `probe.light`.
    case ladder(id: Int, dwellMs: Int, background: Int, window: Double, probe: Probe)
    /// One tile changes every `holdFrames` refreshes. Counters in `skip` are never presented (test of drop detection).
    case frames(id: Int, count: Int, tiles: Int, holdFrames: Int, skip: [Int])

    public var id: Int {
        switch self {
        case let .anchor(id, _), let .black(id, _), let .ladder(id, _, _, _, _), let .frames(id, _, _, _, _): return id
        }
    }

    public var probe: Probe? {
        if case let .ladder(_, _, _, _, probe) = self { return probe }
        return nil
    }
}

public struct ProgramError: LocalizedError, CustomStringConvertible, Equatable {
    public let description: String
    public var errorDescription: String? { description }
    init(_ description: String) { self.description = description }
}

public struct PatternProgram: Codable, Equatable, Sendable {
    public var version: Int
    public var id: String
    public var signal: Signal
    public var refreshHz: Double
    public var session: String
    /// `CALayer.contentsHeadroom` for app-rendered HDR. nil derives it from the brightest code in the program.
    public var headroom: Double?
    public var steps: [Step]

    public init(id: String, signal: Signal, refreshHz: Double = 60, session: String, headroom: Double? = nil, steps: [Step]) {
        self.version = 1
        self.id = id
        self.signal = signal
        self.refreshHz = refreshHz
        self.session = session
        self.headroom = headroom
        self.steps = steps
    }

    public static let maximumSeconds = 300.0

    public var durationSeconds: Double {
        steps.reduce(0) { total, step in
            switch step {
            case let .anchor(_, dwell), let .black(_, dwell), let .ladder(_, dwell, _, _, _):
                return total + Double(dwell) / 1000
            case let .frames(_, count, _, hold, _):
                return total + Double(count * hold) / refreshHz
            }
        }
    }

    public func step(id: Int) -> Step? {
        steps.first { $0.id == id }
    }

    /// Brightest code the program draws, anchors included.
    public var maximumCode: Int {
        steps.reduce(Anchor.levels(signal).light) { brightest, step in
            switch step {
            case let .ladder(_, _, background, _, probe): return max(brightest, background, probe.light, probe.dark)
            default: return brightest
            }
        }
    }

    public var resolvedHeadroom: Double {
        if let headroom { return headroom }
        guard signal == .hdr10pq else { return 1 }
        return max(1, signal.nominal(maximumCode) / Code.referenceWhiteNits)
    }

    public func validate() throws {
        guard version == 1 else { throw ProgramError("未対応のプログラム版です") }
        guard !id.isEmpty, id.count <= 64 else { throw ProgramError("プログラムIDが不正です") }
        guard Marker.isSession(session) else { throw ProgramError("セッションIDが不正です") }
        guard [24, 25, 30, 50, 60].contains(refreshHz) else { throw ProgramError("リフレッシュレートが不正です") }
        if let headroom, !(1...100).contains(headroom) { throw ProgramError("ヘッドルームが範囲外です") }
        guard !steps.isEmpty, steps.count <= 200 else { throw ProgramError("ステップ数が範囲外です") }
        guard Set(steps.map(\.id)).count == steps.count, steps.allSatisfy({ (0...9999).contains($0.id) }) else {
            throw ProgramError("ステップIDが重複しています")
        }
        let codes = 0...Code.maximum
        for step in steps {
            switch step {
            case let .anchor(_, dwell), let .black(_, dwell):
                guard (500...15000).contains(dwell) else { throw ProgramError("滞留時間が範囲外です") }
            case let .ladder(_, dwell, background, window, probe):
                guard (500...15000).contains(dwell) else { throw ProgramError("滞留時間が範囲外です") }
                guard codes.contains(background), codes.contains(probe.dark), codes.contains(probe.light) else {
                    throw ProgramError("コード値が範囲外です")
                }
                guard (0.01...1).contains(window) else { throw ProgramError("ウィンドウが範囲外です") }
                guard probe.light - probe.dark >= 3, (0...9999).contains(probe.k) else {
                    throw ProgramError("プローブの2値が近すぎます")
                }
            case let .frames(_, count, tiles, hold, skip):
                guard (1...3600).contains(count), (2...6).contains(tiles), (1...10).contains(hold) else {
                    throw ProgramError("フレーム列の指定が範囲外です")
                }
                guard skip.allSatisfy({ (1..<count).contains($0) }) else { throw ProgramError("抜くフレームが範囲外です") }
            }
        }
        guard durationSeconds <= PatternProgram.maximumSeconds else { throw ProgramError("プログラムが長すぎます") }
    }
}

public enum Anchor {
    /// Levels for anchors and frame tiles: mid-tones with ample contrast.
    public static func levels(_ signal: Signal) -> (dark: Int, light: Int) {
        switch signal {
        case .sdr709: return (96, 640)
        case .hdr10pq: return (300, 520)
        }
    }
}

/// Program definitions used by both apps.
public enum Programs {
    public static let highRatio = 1.10

    public static func alignment(session: String, signal: Signal, seconds: Int = 280) -> PatternProgram {
        let count = max(1, min(seconds, 290) / 14)
        return PatternProgram(id: "\(signal.rawValue)-alignment", signal: signal, session: session,
                              steps: (0..<count).map { .anchor(id: $0, dwellMs: 14000) })
    }

    public static func frames(session: String, signal: Signal = .sdr709, refreshHz: Double = 60,
                              seconds: Double = 10, tiles: Int = 4, holdFrames: Int = 1, skip: [Int] = []) -> PatternProgram {
        let count = Int(seconds * refreshHz / Double(holdFrames))
        let suffix = skip.isEmpty ? "" : "-skip"
        return PatternProgram(id: "\(signal.rawValue)-frames-\(Int(refreshHz))-h\(holdFrames)\(suffix)", signal: signal,
                              refreshHz: refreshHz, session: session,
                              steps: [.anchor(id: 0, dwellMs: 3000),
                                      .frames(id: 1, count: count, tiles: tiles, holdFrames: holdFrames, skip: skip)])
    }

    /// White and black for exposure and linearity checks.
    public static func whiteBlack(session: String, dwellMs: Int = 8000) -> PatternProgram {
        PatternProgram(id: "sdr709-white-black", signal: .sdr709, session: session, steps: [
            .anchor(id: 0, dwellMs: 2000),
            .ladder(id: 1, dwellMs: dwellMs, background: 0, window: 0.25, probe: Probe(k: 0, dark: 512, light: Code.maximum)),
            .black(id: 2, dwellMs: dwellMs),
        ])
    }

    /// Highlight ladder. Each step probes (L, 1.1 L).
    public static func highLadder(session: String, signal: Signal, window: Double = 0.1,
                                  dwellMs: Int = 6000, headroom: Double? = nil) -> PatternProgram {
        var levels: [Double] = []
        switch signal {
        case .hdr10pq:
            var nits = 100.0
            while nits * highRatio <= 10000 { levels.append(nits); nits *= pow(2, 1.0 / 3) }
        case .sdr709:
            var level = 0.3
            while level * highRatio <= 1 { levels.append(level); level *= pow(2, 1.0 / 6) }
            levels.append(1 / highRatio)
        }
        var steps: [Step] = [.anchor(id: 0, dwellMs: 3000)]
        for (index, level) in levels.enumerated() {
            let dark = signal.code(nominal: level), light = max(signal.code(nominal: level * highRatio), dark + 3)
            steps.append(.ladder(id: index + 1, dwellMs: dwellMs, background: 0, window: window,
                                 probe: Probe(k: index, dark: dark, light: min(light, Code.maximum))))
        }
        let headroomSuffix = headroom.map { "-h\(Int($0))" } ?? ""
        return PatternProgram(id: "\(signal.rawValue)-high-w\(Int((window * 100).rounded()))\(headroomSuffix)",
                              signal: signal, session: session, headroom: headroom, steps: steps)
    }

    /// Shadow ladder. Each step probes (black, L).
    public static func lowLadder(session: String, signal: Signal, dwellMs: Int = 6000) -> PatternProgram {
        let lights: [Int]
        switch signal {
        case .sdr709: lights = [3, 4, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64]
        case .hdr10pq: lights = [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2].map { Code.pq(nits: $0) }.map { max($0, 3) }
        }
        var steps: [Step] = [.anchor(id: 0, dwellMs: 3000), .black(id: 1, dwellMs: dwellMs)]
        for (index, light) in Array(Set(lights)).sorted().enumerated() {
            steps.append(.ladder(id: index + 2, dwellMs: dwellMs, background: 0, window: 0.1,
                                 probe: Probe(k: 100 + index, dark: 0, light: light)))
        }
        return PatternProgram(id: "\(signal.rawValue)-low", signal: signal, session: session, steps: steps)
    }

    public struct Check: Identifiable, Sendable {
        public let id: String
        public let title: String
        public let program: PatternProgram
    }

    /// Programs offered by the stand-alone check screens on both apps.
    public static var check: [Check] {
        let s = Marker.checkSession
        return [
            Check(id: "anchors", title: "アンカーのみ", program: alignment(session: s, signal: .sdr709, seconds: 60)),
            Check(id: "white-black", title: "SDRの白と黒", program: whiteBlack(session: s)),
            Check(id: "sdr-high", title: "SDRの高輝度階段", program: highLadder(session: s, signal: .sdr709, window: 0.25)),
            Check(id: "hdr-high", title: "PQの階段（ウィンドウ10%）", program: highLadder(session: s, signal: .hdr10pq)),
            Check(id: "hdr-high-h2", title: "PQの階段・ヘッドルーム2", program: highLadder(session: s, signal: .hdr10pq, headroom: 2)),
            Check(id: "hdr-high-h8", title: "PQの階段・ヘッドルーム8", program: highLadder(session: s, signal: .hdr10pq, headroom: 8)),
            Check(id: "hdr-high-h49", title: "PQの階段・ヘッドルーム49", program: highLadder(session: s, signal: .hdr10pq, headroom: 49)),
            Check(id: "frames", title: "フレーム列 60", program: frames(session: s)),
            Check(id: "frames-skip", title: "フレーム列 60（1枚抜き）", program: frames(session: s, skip: [300])),
        ]
    }
}
