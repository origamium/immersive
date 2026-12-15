import Foundation

/// A Bayer RAW frame. Values are photosite counts; `black` and `white` map them to linear 0...1.
public struct BayerFrame {
    public let width: Int
    public let height: Int
    /// Row stride in UInt16 elements.
    public let rowStride: Int
    /// Green photosites sit where (x + y) % 2 == greenParity.
    public let greenParity: Int
    public let black: Double
    public let white: Double
    public let pixels: UnsafeBufferPointer<UInt16>

    public init(width: Int, height: Int, rowStride: Int, greenParity: Int, black: Double, white: Double,
                pixels: UnsafeBufferPointer<UInt16>) {
        self.width = width
        self.height = height
        self.rowStride = rowStride
        self.greenParity = greenParity
        self.black = black
        self.white = white
        self.pixels = pixels
    }

    @inline(__always) public func linear(_ value: UInt16) -> Double {
        (Double(value) - black) / (white - black)
    }

    /// Nearest green photosite to a point in sensor pixels.
    @inline(__always) public func green(at point: Point2) -> UInt16? {
        var x = Int(point.x.rounded(.down)), y = Int(point.y.rounded(.down))
        guard x >= 0, y >= 0, x < width, y < height else { return nil }
        if (x + y) & 1 != greenParity { x += x + 1 < width ? 1 : -1 }
        return pixels[y * rowStride + x]
    }

    public struct Preview {
        public let pixels: [UInt8]
        public let width: Int
        public let height: Int
        /// Sensor pixels per preview pixel.
        public let scale: Int
    }

    /// Green-only downsample, stretched for barcode detection. Not used for photometry.
    public func preview(maxWidth: Int = 2048) -> Preview {
        var scale = 2
        while width / scale > maxWidth { scale += 2 }
        let w = width / scale, h = height / scale
        var values = [UInt16](repeating: 0, count: w * h)
        var histogram = [Int](repeating: 0, count: 65536)
        for py in 0..<h {
            for px in 0..<w {
                var sum = 0, count = 0
                let x0 = px * scale, y0 = py * scale
                for y in y0..<(y0 + scale) {
                    let row = y * rowStride
                    var x = x0 + ((y + x0 + greenParity) & 1)
                    while x < x0 + scale {
                        sum += Int(pixels[row + x]); count += 1; x += 2
                    }
                }
                let v = UInt16(sum / max(count, 1))
                values[py * w + px] = v
                histogram[Int(v)] += 1
            }
        }
        var target = Int(Double(w * h) * 0.995), top = 65535
        for (value, n) in histogram.enumerated() {
            target -= n
            if target <= 0 { top = value; break }
        }
        let span = max(Double(top) - black, 1)
        let out = values.map { v -> UInt8 in
            let t = min(max((Double(v) - black) / span, 0), 1)
            return UInt8((t.squareRoot() * 255).rounded())
        }
        return Preview(pixels: out, width: w, height: h, scale: scale)
    }
}

/// A barcode found in a frame, corners in sensor pixels (any order).
public struct DetectedCode: Sendable {
    public let payload: String
    public let corners: [Point2]

    public init(payload: String, corners: [Point2]) {
        self.payload = payload
        self.corners = corners
    }

    public var center: Point2 {
        Point2(corners.reduce(0) { $0 + $1.x } / Double(corners.count), corners.reduce(0) { $0 + $1.y } / Double(corners.count))
    }
}

/// Screen-to-sensor registration from the four anchors.
public enum Registration {
    public struct Result: Sendable {
        public let step: Int
        /// Reference screen pixels → sensor pixels.
        public let homography: Homography
        /// Root-mean-square reprojection error relative to the anchor symbol size.
        public let error: Double
    }

    public static func register(session: String, codes: [DetectedCode]) -> Result? {
        var byStep: [Int: [Corner: DetectedCode]] = [:]
        for code in codes {
            if case let .anchor(s, step, corner)? = Marker(payload: code.payload), s == session, code.corners.count == 4 {
                byStep[step, default: [:]][corner] = code
            }
        }
        guard let (step, anchors) = byStep.first(where: { $0.value.count == 4 }) else { return nil }
        var placements: [Corner: QRPlacement] = [:]
        for corner in Corner.allCases {
            guard let m = QR.matrix(payload: Marker.anchor(session: session, step: step, corner: corner).payload, correction: .M)
            else { return nil }
            placements[corner] = Layout.place(modules: m.size, in: Layout.anchorSquare(corner))
        }
        let screenCenters = Corner.allCases.map { corner -> Point2 in
            let s = placements[corner]!.symbol
            return Point2(Double(s.x) + Double(s.width) / 2, Double(s.y) + Double(s.height) / 2)
        }
        guard let rough = Homography(from: screenCenters, to: Corner.allCases.map { anchors[$0]!.center }) else { return nil }
        var source: [Point2] = [], target: [Point2] = []
        for corner in Corner.allCases {
            var remaining = anchors[corner]!.corners
            for c in placements[corner]!.corners {
                let p = Point2(c.x, c.y), predicted = rough.apply(p)
                guard let nearest = remaining.indices.min(by: {
                    hypot(remaining[$0].x - predicted.x, remaining[$0].y - predicted.y)
                        < hypot(remaining[$1].x - predicted.x, remaining[$1].y - predicted.y)
                }) else { return nil }
                source.append(p)
                target.append(remaining.remove(at: nearest))
            }
        }
        guard let h = Homography(from: source, to: target) else { return nil }
        let size = anchors.values.map { hypot($0.corners[0].x - $0.corners[2].x, $0.corners[0].y - $0.corners[2].y) }.reduce(0, +) / 4
        let sq = zip(source, target).map { s, t -> Double in
            let p = h.apply(s)
            return pow(p.x - t.x, 2) + pow(p.y - t.y, 2)
        }.reduce(0, +) / Double(source.count)
        let error = sq.squareRoot() / max(size, 1)
        guard error < 0.05 else { return nil }
        return Result(step: step, homography: h, error: error)
    }
}

public struct ModuleSamples: Sendable {
    /// Mean linear value of each light / dark module.
    public var light: [Double] = []
    public var dark: [Double] = []
    public var saturated = 0
    public var total = 0
}

public enum Sampler {
    /// Fraction of a module side used for sampling, and grid points per side.
    public static let inner = 0.5
    public static let grid = 5

    public static func modules(frame: BayerFrame, homography: Homography, placement: QRPlacement,
                               matrix: QRMatrix) -> ModuleSamples? {
        guard matrix.size == placement.modules else { return nil }
        var result = ModuleSamples()
        let m = Double(placement.modulePixels)
        for row in 0..<matrix.size {
            for column in 0..<matrix.size {
                let c = placement.center(row: row, column: column)
                var sum = 0.0, count = 0
                for i in 0..<grid {
                    for j in 0..<grid {
                        let dx = (Double(i) / Double(grid - 1) - 0.5) * inner * m
                        let dy = (Double(j) / Double(grid - 1) - 0.5) * inner * m
                        guard let raw = frame.green(at: homography.apply(Point2(c.x + dx, c.y + dy))) else { return nil }
                        let v = frame.linear(raw)
                        if v > Thresholds.saturationLevel { result.saturated += 1 }
                        sum += v; count += 1
                    }
                }
                result.total += count
                if matrix[row, column] { result.dark.append(sum / Double(count)) } else { result.light.append(sum / Double(count)) }
            }
        }
        return result
    }

    /// Row-averaged samples down the left quiet zone, for banding detection.
    public static func quietStrip(frame: BayerFrame, homography: Homography, placement: QRPlacement) -> [Double] {
        let q = placement.quiet, s = placement.symbol
        let x0 = Double(q.x) + Double(s.x - q.x) * 0.2, x1 = Double(q.x) + Double(s.x - q.x) * 0.8
        let rows = max(16, s.height / max(placement.modulePixels / 4, 1))
        return (0..<rows).compactMap { r -> Double? in
            let y = Double(s.y) + (Double(r) + 0.5) * Double(s.height) / Double(rows)
            var sum = 0.0, count = 0
            for i in 0..<9 {
                let x = x0 + (x1 - x0) * Double(i) / 8
                if let raw = frame.green(at: homography.apply(Point2(x, y))) { sum += frame.linear(raw); count += 1 }
            }
            return count > 0 ? sum / Double(count) : nil
        }
    }

    /// Samples on a grid over a screen-space rectangle (may extend beyond the screen).
    public static func region(frame: BayerFrame, homography: Homography, rect: PixelRect, grid: Int = 24) -> [Double] {
        var values: [Double] = []
        for i in 0..<grid {
            for j in 0..<grid {
                let x = Double(rect.x) + (Double(i) + 0.5) * Double(rect.width) / Double(grid)
                let y = Double(rect.y) + (Double(j) + 0.5) * Double(rect.height) / Double(grid)
                if let raw = frame.green(at: homography.apply(Point2(x, y))) { values.append(frame.linear(raw)) }
            }
        }
        return values
    }
}

public enum Banding {
    /// Coefficient of variation after removing a linear trend. 0 means flat.
    public static func coefficient(_ values: [Double]) -> Double {
        let n = Double(values.count)
        guard values.count >= 4 else { return 0 }
        let xs = values.indices.map(Double.init), mx = xs.reduce(0, +) / n, my = values.reduce(0, +) / n
        guard my > 0 else { return 0 }
        let sxx = xs.reduce(0) { $0 + pow($1 - mx, 2) }
        let slope = zip(xs, values).reduce(0) { $0 + ($1.0 - mx) * ($1.1 - my) } / sxx
        let residual = zip(xs, values).map { $1 - (my + slope * ($0 - mx)) }
        return (residual.reduce(0) { $0 + $1 * $1 } / n).squareRoot() / my
    }
}
