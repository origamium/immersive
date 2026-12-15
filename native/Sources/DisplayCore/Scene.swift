import Foundation

/// A filled rectangle at a full-range code value. Quads are drawn in order.
public struct Quad: Equatable, Sendable {
    public var rect: PixelRect
    public var code: Int

    public init(rect: PixelRect, code: Int) {
        self.rect = rect
        self.code = code
    }
}

/// What one display refresh shows.
public struct FrameState: Equatable, Sendable {
    public let stepIndex: Int
    /// Frame counter for `frames` steps.
    public let counter: Int?
    /// The renderer must not present on this refresh.
    public let skip: Bool
}

/// Maps display refreshes to program steps.
public struct Timeline: Sendable {
    public let program: PatternProgram
    private let starts: [Int]
    public let frameCount: Int

    public init(program: PatternProgram) {
        self.program = program
        var starts: [Int] = [], total = 0
        for step in program.steps {
            starts.append(total)
            total += Timeline.frames(of: step, refreshHz: program.refreshHz)
        }
        self.starts = starts
        self.frameCount = total
    }

    public static func frames(of step: Step, refreshHz: Double) -> Int {
        switch step {
        case let .anchor(_, dwell), let .black(_, dwell), let .ladder(_, dwell, _, _, _):
            return max(1, Int((Double(dwell) * refreshHz / 1000).rounded()))
        case let .frames(_, count, _, hold, _):
            return count * hold
        }
    }

    public func startFrame(ofStep index: Int) -> Int { starts[index] }

    public func state(at frame: Int) -> FrameState? {
        guard frame >= 0, frame < frameCount else { return nil }
        var index = starts.count - 1
        while starts[index] > frame { index -= 1 }
        let local = frame - starts[index]
        if case let .frames(_, _, _, hold, skip) = program.steps[index] {
            let counter = local / hold
            return FrameState(stepIndex: index, counter: counter, skip: local % hold == 0 && skip.contains(counter))
        }
        return FrameState(stepIndex: index, counter: nil, skip: false)
    }

    /// Counter each tile shows when `counter` is the newest frame. nil means the tile is still empty.
    public static func tileCounters(newest counter: Int, tiles: Int, skip: [Int]) -> [Int?] {
        (0..<tiles).map { tile in
            var value = counter - ((counter - tile) % tiles + tiles) % tiles
            while value >= 0, skip.contains(value) { value -= tiles }
            return value >= 0 ? value : nil
        }
    }
}

/// A program with every QR generated ahead of time. Building it may take a few seconds for long frame steps.
public struct PreparedProgram: Sendable {
    public let program: PatternProgram
    public let timeline: Timeline
    private let symbols: [String: QRMatrix]

    public init(program: PatternProgram) throws {
        try program.validate()
        var payloads: [Marker] = []
        for step in program.steps {
            switch step {
            case .anchor, .ladder:
                payloads += Corner.allCases.map { .anchor(session: program.session, step: step.id, corner: $0) }
                if let probe = step.probe { payloads.append(.probe(k: probe.k)) }
            case let .frames(_, count, _, _, skip):
                payloads += (0..<count).filter { !skip.contains($0) }.map { .frame(session: program.session, n: $0) }
            case .black:
                break
            }
        }
        var symbols: [String: QRMatrix] = [:]
        for marker in payloads where symbols[marker.payload] == nil {
            guard let matrix = QR.matrix(payload: marker.payload, correction: marker.correction) else {
                throw ProgramError("QRを生成できません: \(marker.payload)")
            }
            symbols[marker.payload] = matrix
        }
        self.program = program
        self.timeline = Timeline(program: program)
        self.symbols = symbols
    }

    public func matrix(_ marker: Marker) -> QRMatrix? { symbols[marker.payload] }

    /// Probe matrices for the prepare acknowledgement.
    public var probeMatrices: [String: String] {
        var result: [String: String] = [:]
        for step in program.steps {
            if let probe = step.probe, let matrix = matrix(.probe(k: probe.k)) {
                result[Marker.probe(k: probe.k).payload] = matrix.encoded
            }
        }
        return result
    }

    public func quads(at frame: Int) -> [Quad]? {
        guard let state = timeline.state(at: frame) else { return nil }
        return quads(step: program.steps[state.stepIndex], counter: state.counter)
    }

    public func quads(step: Step, counter: Int?) -> [Quad] {
        let anchor = Anchor.levels(program.signal)
        var quads = [Quad(rect: Layout.screen, code: 0)]
        func anchors() {
            for corner in Corner.allCases {
                let marker = Marker.anchor(session: program.session, step: step.id, corner: corner)
                if let m = matrix(marker) {
                    PreparedProgram.append(m, in: Layout.anchorSquare(corner), dark: anchor.dark, light: anchor.light, to: &quads)
                }
            }
        }
        switch step {
        case .black:
            break
        case .anchor:
            anchors()
        case let .ladder(_, _, background, window, probe):
            quads[0].code = background
            let area = Layout.window(fraction: window)
            quads.append(Quad(rect: area, code: probe.light))
            if let m = matrix(.probe(k: probe.k)) {
                PreparedProgram.append(m, in: Layout.probeSquare(in: area), dark: probe.dark, light: probe.light, to: &quads)
            }
            anchors()
        case let .frames(_, _, tiles, _, skip):
            let squares = Layout.tileSquares(count: tiles)
            let counters = Timeline.tileCounters(newest: counter ?? 0, tiles: tiles, skip: skip)
            for (square, value) in zip(squares, counters) {
                if let value, let m = matrix(.frame(session: program.session, n: value)) {
                    PreparedProgram.append(m, in: square, dark: anchor.dark, light: anchor.light, to: &quads)
                } else {
                    quads.append(Quad(rect: square, code: anchor.light))
                }
            }
        }
        return quads
    }

    /// Placement of the probe symbol for a ladder step.
    public func probePlacement(step: Step) -> QRPlacement? {
        guard case let .ladder(_, _, _, window, probe) = step, let m = matrix(.probe(k: probe.k)) else { return nil }
        return Layout.place(modules: m.size, in: Layout.probeSquare(in: Layout.window(fraction: window)))
    }

    static func append(_ matrix: QRMatrix, in square: PixelRect, dark: Int, light: Int, to quads: inout [Quad]) {
        let placement = Layout.place(modules: matrix.size, in: square)
        quads.append(Quad(rect: placement.quiet, code: light))
        let m = placement.modulePixels
        for row in 0..<matrix.size {
            var column = 0
            while column < matrix.size {
                guard matrix[row, column] else { column += 1; continue }
                let start = column
                while column < matrix.size, matrix[row, column] { column += 1 }
                quads.append(Quad(rect: PixelRect(x: placement.symbol.x + start * m, y: placement.symbol.y + row * m,
                                                  width: (column - start) * m, height: m), code: dark))
            }
        }
    }
}
