import Foundation

public struct Point2: Equatable, Sendable {
    public var x: Double
    public var y: Double

    public init(_ x: Double, _ y: Double) {
        self.x = x
        self.y = y
    }
}

/// Planar projective transform estimated from four or more point pairs (normalised DLT, least squares).
public struct Homography: Sendable {
    /// Row-major 3×3.
    public let m: [Double]

    public init?(from source: [Point2], to target: [Point2]) {
        guard source.count == target.count, source.count >= 4 else { return nil }
        let (ts, ns) = Homography.normalise(source), (tt, nt) = Homography.normalise(target)
        var ata = [Double](repeating: 0, count: 64), atb = [Double](repeating: 0, count: 8)
        for (s, t) in zip(ns, nt) {
            let rows: [([Double], Double)] = [
                ([s.x, s.y, 1, 0, 0, 0, -s.x * t.x, -s.y * t.x], t.x),
                ([0, 0, 0, s.x, s.y, 1, -s.x * t.y, -s.y * t.y], t.y),
            ]
            for (a, b) in rows {
                for i in 0..<8 {
                    atb[i] += a[i] * b
                    for j in 0..<8 { ata[i * 8 + j] += a[i] * a[j] }
                }
            }
        }
        guard let h = Homography.solve(ata, atb, n: 8) else { return nil }
        let normalised = h + [1]
        guard let inverseTarget = Homography.invert(tt) else { return nil }
        let full = Homography.multiply(inverseTarget, Homography.multiply(normalised, ts))
        guard abs(full[8]) > 1e-12 else { return nil }
        m = full.map { $0 / full[8] }
    }

    public func apply(_ p: Point2) -> Point2 {
        let w = m[6] * p.x + m[7] * p.y + m[8]
        return Point2((m[0] * p.x + m[1] * p.y + m[2]) / w, (m[3] * p.x + m[4] * p.y + m[5]) / w)
    }

    private static func normalise(_ points: [Point2]) -> ([Double], [Point2]) {
        let n = Double(points.count)
        let cx = points.reduce(0) { $0 + $1.x } / n, cy = points.reduce(0) { $0 + $1.y } / n
        let mean = points.reduce(0) { $0 + hypot($1.x - cx, $1.y - cy) } / n
        let s = mean > 0 ? 2.0.squareRoot() / mean : 1
        let t = [s, 0, -s * cx, 0, s, -s * cy, 0, 0, 1]
        return (t, points.map { Point2(s * ($0.x - cx), s * ($0.y - cy)) })
    }

    static func multiply(_ a: [Double], _ b: [Double]) -> [Double] {
        (0..<9).map { index in
            let r = index / 3, c = index % 3
            return a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]
        }
    }

    static func invert(_ a: [Double]) -> [Double]? {
        let det = a[0] * (a[4] * a[8] - a[5] * a[7]) - a[1] * (a[3] * a[8] - a[5] * a[6]) + a[2] * (a[3] * a[7] - a[4] * a[6])
        guard abs(det) > 1e-15 else { return nil }
        return [
            (a[4] * a[8] - a[5] * a[7]) / det, (a[2] * a[7] - a[1] * a[8]) / det, (a[1] * a[5] - a[2] * a[4]) / det,
            (a[5] * a[6] - a[3] * a[8]) / det, (a[0] * a[8] - a[2] * a[6]) / det, (a[2] * a[3] - a[0] * a[5]) / det,
            (a[3] * a[7] - a[4] * a[6]) / det, (a[1] * a[6] - a[0] * a[7]) / det, (a[0] * a[4] - a[1] * a[3]) / det,
        ]
    }

    /// Gaussian elimination with partial pivoting.
    static func solve(_ matrix: [Double], _ vector: [Double], n: Int) -> [Double]? {
        var a = matrix, b = vector
        for col in 0..<n {
            var pivot = col
            for row in col + 1..<n where abs(a[row * n + col]) > abs(a[pivot * n + col]) { pivot = row }
            guard abs(a[pivot * n + col]) > 1e-12 else { return nil }
            if pivot != col {
                for k in 0..<n { a.swapAt(col * n + k, pivot * n + k) }
                b.swapAt(col, pivot)
            }
            for row in col + 1..<n {
                let f = a[row * n + col] / a[col * n + col]
                guard f != 0 else { continue }
                for k in col..<n { a[row * n + k] -= f * a[col * n + k] }
                b[row] -= f * b[col]
            }
        }
        var x = [Double](repeating: 0, count: n)
        for row in stride(from: n - 1, through: 0, by: -1) {
            var sum = b[row]
            for k in row + 1..<n { sum -= a[row * n + k] * x[k] }
            x[row] = sum / a[row * n + row]
        }
        return x
    }
}
