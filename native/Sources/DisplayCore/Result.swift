import Foundation

/// Arbitrary JSON, for values passed through from the other app.
public enum JSONValue: Codable, Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let v = try? c.decode(Bool.self) { self = .bool(v) }
        else if let v = try? c.decode(Double.self) { self = .number(v) }
        else if let v = try? c.decode(String.self) { self = .string(v) }
        else if let v = try? c.decode([JSONValue].self) { self = .array(v) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case let .bool(v): try c.encode(v)
        case let .number(v): try c.encode(v)
        case let .string(v): try c.encode(v)
        case let .array(v): try c.encode(v)
        case let .object(v): try c.encode(v)
        }
    }

    /// From a JSONSerialization value.
    public init(any value: Any?) {
        switch value {
        case nil, is NSNull: self = .null
        case let v as NSNumber:
            self = CFGetTypeID(v) == CFBooleanGetTypeID() ? .bool(v.boolValue) : .number(v.doubleValue)
        case let v as Bool: self = .bool(v)
        case let v as String: self = .string(v)
        case let v as [Any]: self = .array(v.map { JSONValue(any: $0) })
        case let v as [String: Any]: self = .object(v.mapValues { JSONValue(any: $0) })
        default: self = .string(String(describing: value!))
        }
    }

    public subscript(key: String) -> JSONValue? {
        if case let .object(v) = self { return v[key] }
        return nil
    }

    public var string: String? { if case let .string(v) = self { return v }; return nil }
    public var number: Double? { if case let .number(v) = self { return v }; return nil }
    public var bool: Bool? { if case let .bool(v) = self { return v }; return nil }
}

public enum JSON {
    public static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        e.outputFormatting = [.sortedKeys]
        return e
    }()

    public static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .iso8601
        return d
    }()

    /// Encodable → JSONSerialization object, for the link and the Web bridge.
    public static func object<T: Encodable>(_ value: T) throws -> Any {
        try JSONSerialization.jsonObject(with: encoder.encode(value), options: [.fragmentsAllowed])
    }

    /// JSONSerialization object → Decodable.
    public static func decode<T: Decodable>(_ type: T.Type, from object: Any) throws -> T {
        try decoder.decode(type, from: JSONSerialization.data(withJSONObject: object, options: [.fragmentsAllowed]))
    }
}

// MARK: - Contract between the apps

public enum DisplayRoute: String, Codable, Sendable, CaseIterable {
    /// App rendering: CAMetalLayer with preferredDynamicRange.
    case metal
    /// Video output: AVSampleBufferDisplayLayer with tagged pixel buffers.
    case video
}

public enum ModeSwitch: String, Codable, Sendable {
    case switched, notNeeded, disabledByUser, timedOut
}

/// `prepare` payload for display programs.
public struct PreparePayload: Codable, Equatable, Sendable {
    public var kind = "display"
    public var program: PatternProgram
    public var route: DisplayRoute?

    public init(program: PatternProgram, route: DisplayRoute?) {
        self.program = program
        self.route = route
    }
}

/// `display` part of a successful prepare acknowledgement.
public struct DisplayStatus: Codable, Equatable, Sendable {
    public var route: DisplayRoute
    public var signal: Signal
    public var modeSwitch: ModeSwitch
    public var criteriaMatchingEnabled: Bool
    public var eligibleForHDRPlayback: Bool
    public var edrHeadroom: [String: Double]
    public var drawableSize: [Int]
    public var maximumFramesPerSecond: Int
    public var systemVersion: String
    public var headroom: Double?
    public var matrices: [String: String]

    public init(route: DisplayRoute, signal: Signal, modeSwitch: ModeSwitch, criteriaMatchingEnabled: Bool,
                eligibleForHDRPlayback: Bool, edrHeadroom: [String: Double], drawableSize: [Int],
                maximumFramesPerSecond: Int, systemVersion: String, headroom: Double?, matrices: [String: String]) {
        self.route = route
        self.signal = signal
        self.modeSwitch = modeSwitch
        self.criteriaMatchingEnabled = criteriaMatchingEnabled
        self.eligibleForHDRPlayback = eligibleForHDRPlayback
        self.edrHeadroom = edrHeadroom
        self.drawableSize = drawableSize
        self.maximumFramesPerSecond = maximumFramesPerSecond
        self.systemVersion = systemVersion
        self.headroom = headroom
        self.matrices = matrices
    }
}

public struct IrregularInterval: Codable, Equatable, Sendable {
    public var index: Int
    public var ms: Double
}

/// What the TV says it presented. Part of the stop acknowledgement.
public struct Ledger: Codable, Equatable, Sendable {
    public var route: DisplayRoute
    public var framesPresented: Int
    /// Frames whose presentedTime was reported as 0 (not available).
    public var framesWithoutTime: Int
    /// Intervals that differ from the nominal period by more than 10 %.
    public var irregular: [IrregularInterval]
    public var skipped: [Int]
    public var videoDropped: Int?
    public var completed: Bool

    public init(route: DisplayRoute) {
        self.route = route
        framesPresented = 0
        framesWithoutTime = 0
        irregular = []
        skipped = []
        videoDropped = nil
        completed = false
    }
}

/// `display` key in the TV's heartbeat capabilities.
public struct DisplayCapabilities: Codable, Equatable, Sendable {
    public var version = 1
    public var routes: [DisplayRoute]
    public var eligibleForHDRPlayback: Bool
    public var criteriaMatchingEnabled: Bool
    public var maximumFramesPerSecond: Int
    public var systemVersion: String

    public init(routes: [DisplayRoute], eligibleForHDRPlayback: Bool, criteriaMatchingEnabled: Bool,
                maximumFramesPerSecond: Int, systemVersion: String) {
        self.routes = routes
        self.eligibleForHDRPlayback = eligibleForHDRPlayback
        self.criteriaMatchingEnabled = criteriaMatchingEnabled
        self.maximumFramesPerSecond = maximumFramesPerSecond
        self.systemVersion = systemVersion
    }
}

// MARK: - Results

public enum QualityLevel: String, Codable, Sendable {
    case verified, relative, invalid
}

public struct Quality: Codable, Equatable, Sendable {
    public var level: QualityLevel
    public var reasons: [String]

    public init(level: QualityLevel, reasons: [String]) {
        self.level = level
        self.reasons = reasons
    }
}

/// Chain declaration. Values default to 未確認.
public struct Chain: Codable, Equatable, Sendable {
    public static let unknown = "未確認"
    /// Keys that change the meaning of every result; measurements do not start while they are unknown.
    public static let required = ["画質モード", "tvOSのフォーマット"]
    public static let keys = ["画質モード", "トーンマッピング", "tvOSのフォーマット", "ダイナミックレンジに合わせる",
                              "フレームレートに合わせる", "AVRの映像処理", "HDMIレンジ"]

    public var source: String
    public var avr: String
    public var display: String
    public var settings: [String: String]

    public init(source: String = "Apple TV 4K", avr: String = unknown, display: String = unknown,
                settings: [String: String] = Dictionary(uniqueKeysWithValues: keys.map { ($0, unknown) })) {
        self.source = source
        self.avr = avr
        self.display = display
        self.settings = settings
    }

    public var missingRequired: [String] {
        Chain.required.filter { (settings[$0] ?? Chain.unknown).trimmingCharacters(in: .whitespaces).isEmpty || settings[$0] == Chain.unknown }
    }
}

public struct Camera: Codable, Equatable, Sendable {
    public var model: String
    public var lens: String
    public var nd: String?
    public var positionName: String

    public init(model: String, lens: String, nd: String? = nil, positionName: String) {
        self.model = model
        self.lens = lens
        self.nd = nd
        self.positionName = positionName
    }
}

public struct DisplayContext: Codable, Equatable, Sendable {
    public var kind = "display"
    public var schemaVersion = 1
    public var purpose: String?
    public var chain: Chain
    public var avr: JSONValue?
    public var program: PatternProgram
    public var route: DisplayRoute?
    public var tv: DisplayStatus?
    public var camera: Camera
    public var roomLighting: String

    public init(purpose: String? = nil, chain: Chain, program: PatternProgram, route: DisplayRoute?, camera: Camera,
                roomLighting: String) {
        self.purpose = purpose
        self.chain = chain
        self.program = program
        self.route = route
        self.camera = camera
        self.roomLighting = roomLighting
    }
}

public enum DisplayTest: String, Codable, Sendable, CaseIterable {
    case clipHigh, clipLow, frameSequence, relativeLuminance
}

public struct Observations: Codable, Equatable, Sendable {
    public var patches: [PatchObservation] = []
    public var regions: [RegionObservation] = []
    public var frames: [FrameObservation] = []

    public init(patches: [PatchObservation] = [], regions: [RegionObservation] = [], frames: [FrameObservation] = []) {
        self.patches = patches
        self.regions = regions
        self.frames = frames
    }
}

public struct Summary: Codable, Equatable, Sendable {
    public var ladder: LadderSummary?
    public var linearity: Linearity?
    public var frames: FrameSummary?
    public var ledger: Ledger?

    public init(ladder: LadderSummary? = nil, linearity: Linearity? = nil, frames: FrameSummary? = nil, ledger: Ledger? = nil) {
        self.ladder = ladder
        self.linearity = linearity
        self.frames = frames
        self.ledger = ledger
    }
}

public struct Recommendation: Codable, Equatable, Sendable {
    public var name: String
    public var nominal: Double?
    public var basis: String
}

public struct DisplayResult: Codable, Equatable, Identifiable, Sendable {
    public var schemaVersion = 1
    public var kind = "display"
    public var id: UUID
    public var sessionId: UUID?
    public var createdAt: Date
    public var version: String
    public var test: DisplayTest
    public var title: String
    public var context: DisplayContext
    public var quality: Quality
    public var observations: Observations
    public var summary: Summary
    public var recommendations: [Recommendation]?

    public static let currentVersion = "display-lab/1"

    public init(id: UUID = UUID(), sessionId: UUID?, createdAt: Date = Date(), test: DisplayTest, title: String,
                context: DisplayContext, quality: Quality, observations: Observations, summary: Summary,
                recommendations: [Recommendation]? = nil) {
        self.id = id
        self.sessionId = sessionId
        self.createdAt = createdAt
        self.version = DisplayResult.currentVersion
        self.test = test
        self.title = title
        self.context = context
        self.quality = quality
        self.observations = observations
        self.summary = summary
        self.recommendations = recommendations
    }
}

public enum Assessment {
    /// Photometric results are never better than relative: the camera is uncalibrated.
    public static func ladder(_ ladder: LadderSummary, linearity: Linearity?, anchorsStable: Bool) -> Quality {
        var reasons: [String] = ["未校正カメラによる相対評価です。絶対輝度やHDR規格への適合を示しません。"]
        var invalid = false
        if let linearity, !linearity.pass {
            invalid = true
            reasons.append(linearity.residual.map { "露出に対する線形性が不足しています（偏差\(Int(($0 * 100).rounded()))%）。" }
                ?? "線形性を検査できる露出がありません。")
        }
        if !anchorsStable { invalid = true; reasons.append("撮影中にアンカーの位置が変わりました。") }
        let saturated = ladder.points.filter { $0.status == .saturated }.count
        let banding = ladder.points.filter { $0.status == .banding }.count
        let undetermined = ladder.points.filter { $0.status == .undetermined }.count
        let missing = ladder.points.filter { $0.status == .noData }.count
        if saturated > 0 { reasons.append("\(saturated)段で全露出が飽和しました。") }
        if banding > 0 { reasons.append("\(banding)段で帯状のむらが強く、使えませんでした。") }
        if undetermined > 0 { reasons.append("\(undetermined)段はカメラの雑音で判定できませんでした。") }
        if missing > 0 { reasons.append("\(missing)段は撮影できませんでした。") }
        if ladder.usable < 3 { invalid = true; reasons.append("判定できた段が3段未満です。") }
        return Quality(level: invalid ? .invalid : .relative, reasons: reasons)
    }

    public static func frames(_ summary: FrameSummary) -> Quality {
        var reasons: [String] = []
        var invalid = false
        if summary.cadence == .insufficient { invalid = true; reasons.append("読み取れたフレームが不足しています。") }
        if summary.decodeFailureRate > 0.2 {
            reasons.append("カメラフレームの\(Int((summary.decodeFailureRate * 100).rounded()))%でQRを読めませんでした。")
        }
        if let rate = summary.cameraRate, rate < 2 * summary.sourceRate {
            invalid = true
            reasons.append("カメラのフレームレートが表示の2倍未満です。")
        }
        return Quality(level: invalid ? .invalid : .relative, reasons: reasons)
    }

    /// Recommendations only when every condition holds; otherwise none.
    public static func recommendations(_ ladder: LadderSummary, quality: Quality, repeatsAgree: Bool) -> [Recommendation]? {
        guard quality.level != .invalid, repeatsAgree, ladder.signal == .hdr10pq else { return nil }
        switch ladder.mode {
        case .high:
            guard ladder.clipFound, let clip = ladder.clip else { return nil }
            var result = [Recommendation(name: "最大輝度", nominal: clip, basis: "この信号より上は区別されませんでした（公称値）。")]
            if let knee = ladder.knee {
                result.append(Recommendation(name: "ニー", nominal: knee, basis: "ここから上は圧縮されています（公称値）。"))
            }
            return result
        case .low:
            guard let level = ladder.minimumDiscernible else { return nil }
            return [Recommendation(name: "最小輝度", nominal: level, basis: "これより下は黒と区別されませんでした（公称値、測定系の床の範囲内）。")]
        }
    }
}
