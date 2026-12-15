import Foundation

public enum Corner: String, Codable, CaseIterable, Sendable {
    case TL, TR, BL, BR
}

/// QR payloads. The QR standard itself is untouched; only the payload text is ours.
public enum Marker: Equatable, Hashable, Sendable {
    case anchor(session: String, step: Int, corner: Corner)
    case probe(k: Int)
    case frame(session: String, n: Int)

    public var payload: String {
        switch self {
        case let .anchor(session, step, corner): return "IDL1:A:\(session):\(step):\(corner.rawValue)"
        case let .probe(k): return "IDL1:P:\(k)"
        case let .frame(session, n): return "IDL1:F:\(session):\(n)"
        }
    }

    public init?(payload: String) {
        let parts = payload.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        guard parts.count >= 3, parts[0] == "IDL1" else { return nil }
        switch (parts[1], parts.count) {
        case ("A", 5):
            guard Marker.isSession(parts[2]), let step = Marker.number(parts[3]),
                  let corner = Corner(rawValue: parts[4]) else { return nil }
            self = .anchor(session: parts[2], step: step, corner: corner)
        case ("P", 3):
            guard let k = Marker.number(parts[2]) else { return nil }
            self = .probe(k: k)
        case ("F", 4):
            guard Marker.isSession(parts[2]), let n = Marker.number(parts[3]) else { return nil }
            self = .frame(session: parts[2], n: n)
        default:
            return nil
        }
    }

    public var correction: QRCorrection {
        if case .probe = self { return .H }
        return .M
    }

    /// Fixed session used by the stand-alone check screens.
    public static let checkSession = "00000000"

    public static func session(from id: UUID) -> String {
        String(id.uuidString.lowercased().prefix(8))
    }

    public static func isSession(_ value: String) -> Bool {
        value.count == 8 && value.allSatisfy { "0123456789abcdef".contains($0) }
    }

    private static func number(_ value: String) -> Int? {
        guard !value.isEmpty, value.count <= 9, value.allSatisfy({ $0 >= "0" && $0 <= "9" }) else { return nil }
        return Int(value)
    }
}
