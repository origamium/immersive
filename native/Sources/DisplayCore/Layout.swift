import Foundation

public struct PixelRect: Codable, Equatable, Sendable {
    public var x: Int
    public var y: Int
    public var width: Int
    public var height: Int

    public init(x: Int, y: Int, width: Int, height: Int) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    public var maxX: Int { x + width }
    public var maxY: Int { y + height }

    public func scaled(_ factor: Double) -> PixelRect {
        let x0 = Int((Double(x) * factor).rounded()), y0 = Int((Double(y) * factor).rounded())
        let x1 = Int((Double(maxX) * factor).rounded()), y1 = Int((Double(maxY) * factor).rounded())
        return PixelRect(x: x0, y: y0, width: x1 - x0, height: y1 - y0)
    }
}

/// Where a QR symbol sits on screen. Modules are whole, even pixel counts at the reference resolution.
public struct QRPlacement: Equatable, Sendable {
    public let modules: Int
    public let modulePixels: Int
    /// Symbol area without the quiet zone.
    public let symbol: PixelRect

    public var quiet: PixelRect {
        let q = Layout.quietModules * modulePixels
        return PixelRect(x: symbol.x - q, y: symbol.y - q, width: symbol.width + 2 * q, height: symbol.height + 2 * q)
    }

    /// Centre of module (row, column) in reference pixels.
    public func center(row: Int, column: Int) -> (x: Double, y: Double) {
        (Double(symbol.x) + (Double(column) + 0.5) * Double(modulePixels),
         Double(symbol.y) + (Double(row) + 0.5) * Double(modulePixels))
    }

    /// Symbol corners in reference pixels: top-left, top-right, bottom-right, bottom-left.
    public var corners: [(x: Double, y: Double)] {
        [(Double(symbol.x), Double(symbol.y)), (Double(symbol.maxX), Double(symbol.y)),
         (Double(symbol.maxX), Double(symbol.maxY)), (Double(symbol.x), Double(symbol.maxY))]
    }
}

/// Screen layout shared by the renderer (tvOS) and the sampler (iOS). Units are reference pixels.
public enum Layout {
    public static let width = 3840
    public static let height = 2160
    public static let quietModules = 4
    public static let anchorSide = 0.22
    public static let anchorMargin = 0.03
    public static let tileSide = 0.40
    public static let probeFill = 0.9
    public static let probeMaximum = 0.6

    public static var screen: PixelRect { PixelRect(x: 0, y: 0, width: width, height: height) }

    /// Places a symbol (with quiet zone) centred in `square`.
    public static func place(modules: Int, in square: PixelRect) -> QRPlacement {
        let total = modules + 2 * quietModules
        var module = min(square.width, square.height) / total
        module -= module % 2
        module = max(module, 2)
        let side = modules * module
        return QRPlacement(modules: modules, modulePixels: module,
                           symbol: PixelRect(x: square.x + (square.width - side) / 2,
                                             y: square.y + (square.height - side) / 2, width: side, height: side))
    }

    public static func anchorSquare(_ corner: Corner) -> PixelRect {
        let side = even(anchorSide * Double(height)), margin = even(anchorMargin * Double(height))
        let left = corner == .TL || corner == .BL
        let top = corner == .TL || corner == .TR
        return PixelRect(x: left ? margin : width - margin - side, y: top ? margin : height - margin - side,
                         width: side, height: side)
    }

    /// Centred window covering `fraction` of the screen area.
    public static func window(fraction: Double) -> PixelRect {
        let area = min(max(fraction, 0), 1) * Double(width * height)
        var w = even(area.squareRoot()), h = w
        if h > height {
            h = height
            w = min(width, even(area / Double(height)))
        }
        return PixelRect(x: (width - w) / 2, y: (height - h) / 2, width: w, height: h)
    }

    public static func probeSquare(in window: PixelRect) -> PixelRect {
        let side = even(min(Double(min(window.width, window.height)) * probeFill, probeMaximum * Double(height)))
        return PixelRect(x: window.x + (window.width - side) / 2, y: window.y + (window.height - side) / 2,
                         width: side, height: side)
    }

    public static func tileSquares(count: Int) -> [PixelRect] {
        guard count > 0 else { return [] }
        let side = even(min(tileSide * Double(height), 0.9 * Double(width) / Double(count)))
        let gap = (width - side * count) / (count + 1)
        return (0..<count).map { PixelRect(x: gap + $0 * (side + gap), y: (height - side) / 2, width: side, height: side) }
    }

    private static func even(_ value: Double) -> Int {
        let v = Int(value.rounded(.down))
        return v - v % 2
    }
}
