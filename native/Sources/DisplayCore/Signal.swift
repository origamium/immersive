import Foundation

/// Signal encodings a pattern program can request.
public enum Signal: String, Codable, Sendable, CaseIterable {
    case sdr709
    case hdr10pq
}

/// SMPTE ST 2084 (PQ) as specified in ITU-R BT.2100.
public enum PQ {
    static let m1 = 2610.0 / 16384
    static let m2 = 2523.0 / 4096 * 128
    static let c1 = 3424.0 / 4096
    static let c2 = 2413.0 / 4096 * 32
    static let c3 = 2392.0 / 4096 * 32

    /// Inverse EOTF: nominal luminance [cd/m²] → non-linear signal E′ (0...1).
    public static func signal(nits: Double) -> Double {
        let y = pow(min(max(nits, 0), 10000) / 10000, m1)
        return pow((c1 + c2 * y) / (1 + c3 * y), m2)
    }

    /// EOTF: non-linear signal E′ → nominal luminance [cd/m²].
    public static func nits(signal: Double) -> Double {
        let e = pow(min(max(signal, 0), 1), 1 / m2)
        return 10000 * pow(max(e - c1, 0) / (c2 - c3 * e), 1 / m1)
    }
}

/// 10-bit code values. Programs use full-range codes (0...1023); HDMI and the video route use narrow-range Y′.
public enum Code {
    public static let maximum = 1023
    /// HDR Reference White (ITU-R BT.2408).
    public static let referenceWhiteNits = 203.0

    public static func full(signal: Double) -> Int {
        Int((min(max(signal, 0), 1) * Double(maximum)).rounded())
    }

    public static func signal(full code: Int) -> Double {
        Double(min(max(code, 0), maximum)) / Double(maximum)
    }

    public static func narrow(signal: Double) -> Int {
        Int((876 * min(max(signal, 0), 1) + 64).rounded())
    }

    public static func narrow(full code: Int) -> Int {
        narrow(signal: signal(full: code))
    }

    public static func pq(nits: Double) -> Int {
        full(signal: PQ.signal(nits: nits))
    }
}

extension Signal {
    /// The level a code requests. PQ: cd/m². SDR: fraction of reference white (BT.1886, zero black).
    public func nominal(_ code: Int) -> Double {
        switch self {
        case .hdr10pq: return PQ.nits(signal: Code.signal(full: code))
        case .sdr709: return pow(Code.signal(full: code), 2.4)
        }
    }

    /// Inverse of `nominal`.
    public func code(nominal: Double) -> Int {
        switch self {
        case .hdr10pq: return Code.pq(nits: nominal)
        case .sdr709: return Code.full(signal: pow(min(max(nominal, 0), 1), 1 / 2.4))
        }
    }

    public var nominalUnit: String {
        switch self {
        case .hdr10pq: return "cd/m²"
        case .sdr709: return "白比"
        }
    }
}
