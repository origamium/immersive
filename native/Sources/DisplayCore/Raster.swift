import Foundation

/// CPU rasterisation for the video route and for tests.
public enum Raster {
    /// Fills a 16-bit luma plane. `value` maps a full-range code to the stored sample.
    public static func fill(_ quads: [Quad], into plane: UnsafeMutablePointer<UInt16>, width: Int, height: Int,
                            rowStride: Int, scale: Double, value: (Int) -> UInt16) {
        var table = [UInt16](repeating: 0, count: Code.maximum + 1)
        for code in 0...Code.maximum { table[code] = value(code) }
        for quad in quads {
            let r = quad.rect.scaled(scale)
            let x0 = max(r.x, 0), x1 = min(r.maxX, width), y0 = max(r.y, 0), y1 = min(r.maxY, height)
            guard x0 < x1, y0 < y1 else { continue }
            let v = table[min(max(quad.code, 0), Code.maximum)]
            for y in y0..<y1 {
                (plane + y * rowStride + x0).update(repeating: v, count: x1 - x0)
            }
        }
    }

    /// Fills an interleaved Cb/Cr plane with a neutral value.
    public static func neutralChroma(_ plane: UnsafeMutablePointer<UInt16>, rows: Int, rowStride: Int, value: UInt16) {
        for y in 0..<rows { (plane + y * rowStride).update(repeating: value, count: rowStride) }
    }

    /// Triangle vertices (x, y in NDC; code / 1023; 0) for the Metal route.
    public static func vertices(_ quads: [Quad], width: Int, height: Int) -> [SIMD4<Float>] {
        let sx = Double(width) / Double(Layout.width)
        var out: [SIMD4<Float>] = []
        out.reserveCapacity(quads.count * 6)
        for quad in quads {
            let r = quad.rect.scaled(sx)
            let l = Float(2 * Double(r.x) / Double(width) - 1), rr = Float(2 * Double(r.maxX) / Double(width) - 1)
            let t = Float(1 - 2 * Double(r.y) / Double(height)), b = Float(1 - 2 * Double(r.maxY) / Double(height))
            let c = Float(Code.signal(full: quad.code))
            out += [SIMD4(l, t, c, 0), SIMD4(rr, t, c, 0), SIMD4(l, b, c, 0), SIMD4(rr, t, c, 0), SIMD4(rr, b, c, 0), SIMD4(l, b, c, 0)]
        }
        return out
    }

    /// Summarises presentation timestamps (0 when unavailable) into a ledger.
    public static func ledger(route: DisplayRoute, presented: [Double], refreshHz: Double, skipped: [Int], completed: Bool) -> Ledger {
        var ledger = Ledger(route: route)
        ledger.framesPresented = presented.count
        ledger.framesWithoutTime = presented.filter { $0 <= 0 }.count
        ledger.skipped = skipped
        ledger.completed = completed
        let period = 1 / refreshHz
        for index in 1..<max(presented.count, 1) {
            let a = presented[index - 1], b = presented[index]
            guard a > 0, b > 0 else { continue }
            let dt = b - a
            if abs(dt - period) / period > 0.1, ledger.irregular.count < 200 {
                ledger.irregular.append(IrregularInterval(index: index, ms: (dt * 1000 * 100).rounded() / 100))
            }
        }
        return ledger
    }
}
