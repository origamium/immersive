import Foundation

/// One receiver setting on the control protocol. The text that sets it is the text that reports it ("PSBAS 52"), so one entry describes both.
public struct ReceiverSetting: Identifiable, Sendable {
    public enum Group: CaseIterable, Sendable {
        case sound, audyssey, surround, subwoofer, video, system
        public var queries: [String] { ReceiverSetting.all.filter { $0.group == self }.map(\.query) }
    }
    public struct Choice: Identifiable, Hashable, Sendable {
        public let token: String
        public let title: String
        public var id: String { token }
    }
    /// How a number is written: around 50 with half steps ("485" is −1.5 dB), as dB below zero, or as plain digits.
    public enum Wire: Sendable { case centered, attenuation, digits(Int) }
    public enum Kind: Sendable {
        case toggle
        case choice([Choice])
        case level(ClosedRange<Double>, step: Double, unit: String, Wire)
    }

    /// Everything before the value, with its separator.
    public let key: String
    public let title: String
    public let group: Group
    public let kind: Kind
    public let query: String
    /// Two entries can share a key: dialog level is a switch and a number.
    public var id: String { title }

    init(_ key: String, _ title: String, _ group: Group, _ kind: Kind, query: String? = nil) {
        self.key = key
        self.title = title
        self.group = group
        self.kind = kind
        self.query = query ?? (key.hasSuffix(" ") ? key + "?" : key + " ?")
    }

    /// The command that sets a value, or nil when the receiver does not take it.
    public func wire(_ token: String) -> String? {
        switch kind {
        case .toggle: return ["ON", "OFF"].contains(token) ? key + token : nil
        case .choice(let choices): return choices.contains { $0.token == token } ? key + token : nil
        case .level: return number(token).flatMap { self.token($0) } == token ? key + token : nil
        }
    }

    public func token(_ value: Double) -> String? {
        guard case .level(let range, let step, _, let wire) = kind, range.contains(value), (value / step).rounded() * step == value else { return nil }
        switch wire {
        case .centered: return ReceiverLevel.token(value)
        case .attenuation: return String(format: "%02d", Int(-value))
        case .digits(let count): return String(format: "%0\(count)d", Int(value))
        }
    }

    public func number(_ token: String) -> Double? {
        guard case .level(_, _, _, let wire) = kind, let raw = Double(token) else { return nil }
        switch wire {
        case .centered: return ReceiverLevel.number(token)
        case .attenuation: return -raw
        case .digits: return raw
        }
    }

    /// The value in words.
    public func text(_ token: String) -> String? {
        switch kind {
        case .toggle: return token == "ON" ? "オン" : token == "OFF" ? "オフ" : nil
        case .choice(let choices): return choices.first { $0.token == token }?.title
        case .level(_, _, let unit, _): return number(token).map { "\($0.formatted()) \(unit)".trimmingCharacters(in: .whitespaces) }
        }
    }

    private static func choices(_ pairs: KeyValuePairs<String, String>) -> Kind { .choice(pairs.map { Choice(token: $0.key, title: $0.value) }) }

    /// Value lists follow the receiver's own capability file and Denon's control protocol documents.
    /// A setting appears on screen only after the receiver has answered for it.
    public static let all: [ReceiverSetting] = [
        .init("PSTONE CTRL ", "トーンコントロール", .sound, .toggle),
        .init("PSBAS ", "低音", .sound, .level(-6...6, step: 1, unit: "dB", .centered)),
        .init("PSTRE ", "高音", .sound, .level(-6...6, step: 1, unit: "dB", .centered)),
        .init("PSDEH ", "ダイアログエンハンサー", .sound, choices(["OFF": "オフ", "LOW": "弱", "MED": "中", "HIGH": "強"])),
        .init("PSDIL ", "ダイアログレベル調整", .sound, .toggle),
        .init("PSDIL ", "ダイアログレベル", .sound, .level(-12...12, step: 0.5, unit: "dB", .centered)),
        .init("PSRSTR ", "リストアラー", .sound, choices(["OFF": "オフ", "LOW": "弱", "MED": "中", "HI": "強"])),
        .init("PSGEQ ", "グラフィックEQ", .sound, .toggle),
        .init("PSDELAY ", "オーディオディレイ", .sound, .level(0...500, step: 1, unit: "ms", .digits(3))),

        .init("PSMULTEQ:", "MultEQ XT32", .audyssey, choices(["AUDYSSEY": "リファレンス", "FLAT": "フラット", "BYP.LR": "L/R バイパス", "OFF": "オフ"])),
        .init("PSDYNEQ ", "ダイナミックEQ", .audyssey, .toggle),
        .init("PSREFLEV ", "リファレンスレベルオフセット", .audyssey, choices(["0": "0 dB", "5": "5 dB", "10": "10 dB", "15": "15 dB"])),
        .init("PSDYNVOL ", "ダイナミックボリューム", .audyssey, choices(["OFF": "オフ", "LIT": "弱", "MED": "中", "HEV": "強"])),
        .init("PSLFC ", "Audyssey LFC", .audyssey, .toggle),
        .init("PSCNTAMT ", "コンテインメント量", .audyssey, .level(1...7, step: 1, unit: "", .digits(2))),

        .init("PSCINEMA EQ.", "シネマEQ", .surround, .toggle),
        .init("PSLOM ", "ラウドネスマネージメント", .surround, .toggle),
        .init("PSDRC ", "ダイナミックコンプレッション", .surround, choices(["OFF": "オフ", "LOW": "弱", "MID": "中", "HI": "強", "AUTO": "自動"])),
        .init("PSDIC ", "ダイアログコントロール", .surround, .level(0...6, step: 1, unit: "", .digits(2))),
        .init("PSCES ", "センタースプレッド", .surround, .toggle),
        .init("PSSPV ", "スピーカーバーチャライザー", .surround, .toggle),
        .init("PSNEURAL ", "DTS Neural:X", .surround, .toggle),
        .init("PSIMAX ", "IMAX", .surround, choices(["AUTO": "自動", "OFF": "オフ"])),
        .init("PSAUROMODE ", "Auro-3Dモード", .surround, choices(["DRCT": "ダイレクト", "EXP": "チャンネル拡張"])),
        .init("PSAUROPR ", "Auro-Matic 3Dプリセット", .surround, choices(["SMA": "小", "MED": "中", "LAR": "大", "SPE": "スピーチ", "MOV": "ムービー"])),
        .init("PSAUROST ", "Auro-Matic 3D強度", .surround, .level(1...16, step: 1, unit: "", .digits(2))),

        .init("PSSWL ", "サブウーファーレベル", .subwoofer, .level(-12...12, step: 0.5, unit: "dB", .centered)),
        .init("PSLFE ", "LFEレベル", .subwoofer, .level(-10...0, step: 1, unit: "dB", .attenuation)),
        .init("PSBSC ", "Bass Sync", .subwoofer, .level(0...16, step: 1, unit: "ms", .digits(2))),
        .init("SSSWM ", "サブウーファーモード", .subwoofer, choices(["LFE": "LFE", "L+M": "LFE+メイン"])),
        .init("SSLFL ", "LFEのローパスフィルター", .subwoofer,
              choices(["080": "80 Hz", "090": "90 Hz", "100": "100 Hz", "110": "110 Hz", "120": "120 Hz", "150": "150 Hz", "180": "180 Hz", "200": "200 Hz", "250": "250 Hz"])),

        .init("VSMONI", "HDMI映像出力", .video, choices(["AUTO": "自動", "1": "モニター1", "2": "モニター2"])),
        .init("VSAUDIO ", "HDMI音声出力", .video, choices(["AMP": "AVアンプ", "TV": "テレビ"])),
        .init("VSVPM", "ビデオモード", .video, choices(["AUTO": "自動", "GAME": "ゲーム", "MOVI": "ムービー"])),

        .init("SLP", "スリープタイマー", .system,
              choices(["OFF": "オフ", "030": "30分", "060": "60分", "090": "90分", "120": "120分"]), query: "SLP?"),
        .init("ECO", "ECOモード", .system, choices(["ON": "オン", "AUTO": "自動", "OFF": "オフ"]), query: "ECO?"),
        .init("STBY", "オートスタンバイ", .system, choices(["OFF": "オフ", "15M": "15分", "30M": "30分", "60M": "60分"]), query: "STBY?"),
        .init("DIM ", "本体表示の明るさ", .system, choices(["BRI": "明るい", "DIM": "薄暗い", "DAR": "暗い", "OFF": "消灯"])),
        .init("MNZST ", "全ゾーンステレオ", .system, .toggle, query: "MNZST?"),
        .init("SSVCTZMALIM ", "音量の上限", .system, choices(["OFF": "なし", "060": "60", "070": "70", "080": "80"]), query: "SSVCTZMA ?"),
    ]

    static func accepts(_ wire: String) -> Bool {
        all.contains { wire.hasPrefix($0.key) && $0.wire(String(wire.dropFirst($0.key.count))) == wire }
    }
}

/// Levels on the control protocol: 50 is 0 dB, and half steps take a third digit ("485" is −1.5 dB).
enum ReceiverLevel {
    static func token(_ decibels: Double) -> String? {
        guard (-12...12).contains(decibels), (decibels * 2).rounded() == decibels * 2 else { return nil }
        let halves = Int(decibels * 2) + 100
        return "\(halves / 2)" + (halves % 2 == 0 ? "" : "5")
    }

    static func number(_ token: String) -> Double? {
        Double(token).map { (token.count > 2 ? $0 / 10 : $0) - 50 }
    }
}

/// The receiver's speaker setup menu: what a measurement has to be compared with.
public struct ReceiverSpeakerSetup: Codable, Equatable, Sendable {
    /// `LAR`, `SMA` or `NON` per group; the subwoofer group has its count ("1SP") instead.
    public var sizes: [String: String] = [:]
    public var singleBack = false
    /// Hz per group. While `usesSharedCrossover` is set, `sharedCrossover` applies to every small speaker instead.
    public var crossovers: [String: Int] = [:]
    public var sharedCrossover: Int?
    public var usesSharedCrossover = false
    /// Hundredths of a metre (or of a foot) per channel.
    public var distances: [String: Int] = [:]
    public var distanceInFeet = false
    /// dB per channel from the setup menu. The trims per input (`CV`) are separate.
    public var levels: [String: Double] = [:]

    /// The receiver ignores anything farther away.
    public var longestDistance: Int { distanceInFeet ? 6000 : 1800 }

    public init() {}

    /// One change to the setup menu, in the form the receiver reports it.
    public enum Change: Equatable, Sendable {
        case size(String, large: Bool), sharedCrossover(Bool), crossover(String, Int), distance(String, Int), level(String, Double)

        public func wire() throws -> String {
            func code(_ text: String, _ length: ClosedRange<Int>) throws -> String {
                guard length.contains(text.count), text.allSatisfy({ $0.isASCII && ($0.isUppercase || $0.isNumber) }) else { throw DenonError.invalid("Invalid speaker code") }
                return text
            }
            switch self {
            case .size(let group, let large): return "SSSPC\(try code(group, 3...3)) " + (large ? "LAR" : "SMA")
            case .sharedCrossover(let on): return "SSCFR " + (on ? "ALL" : "IDV")
            case .crossover(let group, let hertz):
                // Values off this grid are ignored without an answer.
                guard ReceiverSpeakerSetup.crossoverChoices.contains(hertz) else { throw DenonError.invalid("選べないクロスオーバー周波数です") }
                return "SSCFR\(try code(group, 3...3)) " + String(format: "%03d", hertz)
            case .distance(let channel, let hundredths):
                guard (0...6000).contains(hundredths) else { throw DenonError.invalid("距離は0〜18 m（60 ft）です") }
                return "SSSDE\(try code(channel, 1...3)) " + String(format: "%04d", hundredths)
            case .level(let channel, let decibels):
                guard let token = ReceiverLevel.token(decibels) else { throw DenonError.invalid("レベルは−12〜＋12 dB、0.5 dB刻みです") }
                return "SSLEV\(try code(channel, 1...3)) " + token
            }
        }

        /// What to ask to see whether the receiver took it.
        public var query: String {
            switch self {
            case .size: return "SSSPC ?"
            case .sharedCrossover, .crossover: return "SSCFR ?"
            case .distance: return "SSSDE ?"
            case .level: return "SSLEV ?"
            }
        }
    }

    public static let queries = ["SSSPC ?", "SSCFR ?", "SSSDE ?", "SSLEV ?"]
    public static let crossoverChoices = [40, 60, 70, 80, 90, 100, 110, 120, 150, 180, 200, 250]
    /// Setup menu groups, their channels and whether they have a size and crossover.
    public static let groups: [(code: String, title: String, channels: [String])] = [
        ("FRO", "フロント", ["FL", "FR"]), ("CEN", "センター", ["C"]), ("SUA", "サラウンド", ["SL", "SR"]), ("SBK", "サラウンドバック", ["SBL", "SBR", "SB"]),
        ("FRW", "フロントワイド", ["FWL", "FWR"]), ("FRH", "フロントハイト", ["FHL", "FHR"]), ("TFR", "トップフロント", ["TFL", "TFR"]),
        ("TPM", "トップミドル", ["TML", "TMR"]), ("TPR", "トップリア", ["TRL", "TRR"]), ("RHE", "リアハイト", ["RHL", "RHR"]),
        ("FRD", "フロントDolby", ["FDL", "FDR"]), ("SUD", "サラウンドDolby", ["SDL", "SDR"]), ("BKD", "バックDolby", ["BDL", "BDR"]),
        ("SHE", "サラウンドハイト", ["SHL", "SHR"]), ("TPS", "トップサラウンド", ["TS"]), ("CHE", "センターハイト", ["CH"]),
        ("SWF", "サブウーファー", ["SW", "SW2"]),
    ]

    public static func group(of channel: String) -> String? { groups.first { $0.channels.contains(channel) }?.code }

    /// Groups that have speakers, with the channels the receiver lists for them.
    public var installed: [(code: String, title: String, channels: [String])] {
        Self.groups.compactMap { group in
            guard let size = sizes[group.code], size != "NON" else { return nil }
            var channels = group.channels.filter { distances[$0] != nil || levels[$0] != nil }
            // Both a pair and a single back speaker are listed; only one of them exists.
            if group.code == "SBK" { channels.removeAll { ($0 == "SB") != singleBack } }
            if group.code == "SWF", size == "1SP" { channels.removeAll { $0 == "SW2" } }
            return channels.isEmpty ? nil : (group.code, group.title, channels)
        }
    }

    /// nil for speakers that get the full range.
    public func crossover(of channel: String) -> Int? {
        guard let group = Self.group(of: channel), sizes[group] == "SMA" else { return nil }
        return usesSharedCrossover ? sharedCrossover : crossovers[group]
    }

    /// The changes that turn this setup into `target`. Only what both sides report is compared.
    public func changes(to target: ReceiverSpeakerSetup) -> [Change] {
        var list: [Change] = []
        for (group, size) in target.sizes.sorted(by: { $0.key < $1.key }) where ["LAR", "SMA"].contains(size) && sizes[group] != nil && sizes[group] != size {
            list.append(.size(group, large: size == "LAR"))
        }
        if usesSharedCrossover != target.usesSharedCrossover { list.append(.sharedCrossover(target.usesSharedCrossover)) }
        if target.usesSharedCrossover {
            if let hertz = target.sharedCrossover, hertz != sharedCrossover { list.append(.crossover("ALL", hertz)) }
        } else {
            for (group, hertz) in target.crossovers.sorted(by: { $0.key < $1.key }) where crossovers[group] != nil && crossovers[group] != hertz { list.append(.crossover(group, hertz)) }
        }
        if distanceInFeet == target.distanceInFeet {
            for (channel, value) in target.distances.sorted(by: { $0.key < $1.key }) where distances[channel] != nil && distances[channel] != value { list.append(.distance(channel, value)) }
        }
        for (channel, value) in target.levels.sorted(by: { $0.key < $1.key }) where levels[channel] != nil && levels[channel] != value { list.append(.level(channel, value)) }
        return list
    }

    /// Takes one line of a reply. Returns false for anything that is not speaker setup.
    public mutating func apply(_ line: String) -> Bool {
        guard line.count > 5, ["SSSPC", "SSCFR", "SSSDE", "SSLEV"].contains(String(line.prefix(5))) else { return false }
        let family = line.prefix(5), parts = line.dropFirst(5).split(separator: " ").map(String.init)
        if family == "SSCFR", line.dropFirst(5).first == " " {
            if let mode = parts.first, ["ALL", "IDV"].contains(mode) { usesSharedCrossover = mode == "ALL" }
            return true
        }
        guard parts.count == 2 else { return true }
        let (code, value) = (parts[0], parts[1])
        switch family {
        case "SSSPC":
            // Surround back also reports how many there are ("SSSPCSBK 2SP").
            if ["LAR", "SMA", "NON"].contains(value) || code == "SWF" { sizes[code] = value } else if code == "SBK" { singleBack = value == "1SP" }
        case "SSCFR":
            if code == "ALL" { sharedCrossover = Int(value) } else if let hertz = Int(value) { crossovers[code] = hertz }
        case "SSSDE":
            if code == "STP" { distanceInFeet = value.hasSuffix("F") } else if let distance = Int(value) { distances[code] = distance }
        default:
            if let level = ReceiverLevel.number(value) { levels[code] = level }
        }
        return true
    }
}

/// What the receiver has reported on its control port, newest value per setting.
public struct ReceiverReport: Sendable {
    private var values: [String: String] = [:]
    /// What has been reported since `startRound`.
    private var fresh: Set<String> = []
    public private(set) var speakers = ReceiverSpeakerSetup()
    /// Input channels as "front/surround/.LFE", e.g. "3/2/.1". Empty without a signal.
    public private(set) var inputFormat: String?
    public private(set) var inputHDR: String?
    public private(set) var outputHDR: String?

    public init() {}

    /// The receiver also repeats these by itself when the signal changes.
    public static let signalQueries = ["SSINFAISFOR ?", "SSINFSIGHDR ?"]
    public static let queries = signalQueries + ReceiverSetting.all.map(\.query).reduce(into: []) { if $0.last != $1 { $0.append($1) } }

    /// To be called before all settings are asked for again…
    public mutating func startRound() { fresh = [] }
    /// …and once the answers are in: the receiver keeps silent about what the present input or mode does not have.
    public mutating func endRound() { values = values.filter { fresh.contains($0.key) } }

    private static let keys = ReceiverSetting.all.map(\.key).sorted { $0.count > $1.count }

    public subscript(setting: ReceiverSetting) -> String? {
        if case .toggle = setting.kind { return values[setting.key + "?"] }
        return values[setting.key]
    }

    @discardableResult public mutating func apply(_ line: String) -> Bool {
        if speakers.apply(line) { return true }
        func text(after prefix: String) -> String? {
            guard line.hasPrefix(prefix) else { return nil }
            let text = line.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces)
            // "---" and " / /.0" stand for no signal.
            return text.contains { $0.isLetter || ("1"..."9").contains($0) } ? text : ""
        }
        if let format = text(after: "SSINFAISFOR") { inputFormat = format; return true }
        if let range = text(after: "SSINFSIGHDR I") { inputHDR = range; return true }
        if let range = text(after: "SSINFSIGHDR O") { outputHDR = range; return true }
        guard let key = Self.keys.first(where: { line.hasPrefix($0) }) else { return false }
        let token = String(line.dropFirst(key.count)).trimmingCharacters(in: .whitespaces)
        let isSwitch = ["ON", "OFF"].contains(token)
        // The number under the same key stays valid while the switch changes.
        for name in (isSwitch ? [key + "?"] : []) + (isSwitch && key == "PSDIL " ? [] : [key]) {
            values[name] = token
            fresh.insert(name)
        }
        return true
    }
}
