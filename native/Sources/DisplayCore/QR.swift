import CoreGraphics
import CoreImage
import Foundation

public enum QRCorrection: String, Codable, Sendable {
    case L, M, Q, H
}

/// Module matrix of a QR symbol without quiet zone. `true` is a dark module.
public struct QRMatrix: Equatable, Sendable {
    public let size: Int
    public let dark: [Bool]

    public init?(size: Int, dark: [Bool]) {
        guard size >= 21, (size - 17) % 4 == 0, dark.count == size * size else { return nil }
        self.size = size
        self.dark = dark
    }

    public subscript(row: Int, column: Int) -> Bool {
        dark[row * size + column]
    }

    /// Rows of 0/1 joined by "/". Used in the prepare acknowledgement.
    public var encoded: String {
        (0..<size).map { row in
            String((0..<size).map { self[row, $0] ? "1" : "0" })
        }.joined(separator: "/")
    }

    public init?(encoded: String) {
        let rows = encoded.split(separator: "/")
        guard let size = rows.first?.count, rows.count == size,
              rows.allSatisfy({ $0.count == size && $0.allSatisfy { $0 == "0" || $0 == "1" } }) else { return nil }
        self.init(size: size, dark: rows.flatMap { $0.map { $0 == "1" } })
    }
}

public enum QR {
    private static let context = CIContext()

    /// Generates a standard QR symbol with Core Image and returns its modules.
    public static func matrix(payload: String, correction: QRCorrection) -> QRMatrix? {
        guard let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(Data(payload.utf8), forKey: "inputMessage")
        filter.setValue(correction.rawValue, forKey: "inputCorrectionLevel")
        guard let image = filter.outputImage else { return nil }
        let extent = image.extent.integral
        let width = Int(extent.width), height = Int(extent.height)
        guard width > 0, height > 0 else { return nil }
        var pixels = [UInt8](repeating: 255, count: width * height)
        context.render(image, toBitmap: &pixels, rowBytes: width, bounds: extent, format: .L8,
                       colorSpace: CGColorSpaceCreateDeviceGray())
        var minX = width, minY = height, maxX = -1, maxY = -1
        for y in 0..<height {
            for x in 0..<width where pixels[y * width + x] < 128 {
                minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
            }
        }
        let size = maxX - minX + 1
        guard maxX >= 0, size == maxY - minY + 1 else { return nil }
        var dark = [Bool](repeating: false, count: size * size)
        for row in 0..<size {
            for column in 0..<size {
                dark[row * size + column] = pixels[(minY + row) * width + minX + column] < 128
            }
        }
        guard var matrix = QRMatrix(size: size, dark: dark) else { return nil }
        // The bitmap row order is not documented; the corner without a finder pattern must be bottom-right.
        if !matrix.hasFinder(row: 0, column: size - 7), matrix.hasFinder(row: size - 7, column: size - 7) {
            matrix = matrix.flippedVertically()
        }
        guard matrix.hasFinder(row: 0, column: 0), matrix.hasFinder(row: 0, column: size - 7),
              matrix.hasFinder(row: size - 7, column: 0) else { return nil }
        return matrix
    }
}

extension QRMatrix {
    func hasFinder(row: Int, column: Int) -> Bool {
        for r in 0..<7 {
            for c in 0..<7 {
                let ring = max(abs(r - 3), abs(c - 3))
                if self[row + r, column + c] != (ring != 2) { return false }
            }
        }
        return true
    }

    func flippedVertically() -> QRMatrix {
        var dark = [Bool](repeating: false, count: size * size)
        for row in 0..<size {
            for column in 0..<size { dark[row * size + column] = self[size - 1 - row, column] }
        }
        return QRMatrix(size: size, dark: dark)!
    }
}
