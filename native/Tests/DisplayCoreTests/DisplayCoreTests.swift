import XCTest
@testable import DisplayCore

final class SignalTests: XCTestCase {
    func testPQKnownPoints() {
        // (nits, full-range C, narrow-range D) from docs/display-lab/measurement-theory.md §2.1
        for (nits, full, narrow) in [(0.0, 0, 64), (100.0, 520, 509), (203.0, 594, 573), (1000.0, 769, 723), (10000.0, 1023, 940)] {
            XCTAssertEqual(Code.pq(nits: nits), full, "C at \(nits)")
            XCTAssertEqual(Code.narrow(signal: PQ.signal(nits: nits)), narrow, "D at \(nits)")
        }
        for nits in [0.005, 0.1, 1, 100, 203, 1000, 4000] {
            XCTAssertEqual(PQ.nits(signal: PQ.signal(nits: nits)), nits, accuracy: nits * 1e-9)
        }
        XCTAssertEqual(Code.narrow(full: 0), 64)
        XCTAssertEqual(Code.narrow(full: 1023), 940)
        XCTAssertEqual(Code.full(signal: 2), 1023)
        XCTAssertEqual(Code.full(signal: -1), 0)
    }

    func testNominalRoundTrip() {
        for signal in Signal.allCases {
            for code in [16, 200, 520, 900, 1023] {
                XCTAssertEqual(signal.code(nominal: signal.nominal(code)), code, "\(signal) \(code)")
            }
        }
        XCTAssertEqual(Signal.sdr709.nominal(1023), 1, accuracy: 1e-12)
    }
}

final class MarkerTests: XCTestCase {
    func testRoundTrip() {
        let markers: [Marker] = [.anchor(session: "a1b2c3d4", step: 12, corner: .BR), .probe(k: 7), .frame(session: "00000000", n: 3599)]
        for marker in markers { XCTAssertEqual(Marker(payload: marker.payload), marker) }
        XCTAssertEqual(Marker.anchor(session: "a1b2c3d4", step: 1, corner: .TL).payload, "IDL1:A:a1b2c3d4:1:TL")
        XCTAssertEqual(Marker.probe(k: 7).correction, .H)
        XCTAssertEqual(Marker.session(from: UUID(uuidString: "A1B2C3D4-0000-0000-0000-000000000000")!), "a1b2c3d4")
    }

    func testRejectsMalformed() {
        for payload in ["", "IDL1", "IDL2:P:1", "IDL1:P:-1", "IDL1:P:+1", "IDL1:P:1:2", "IDL1:A:A1B2C3D4:1:TL",
                        "IDL1:A:a1b2c3d4:1:XX", "IDL1:F:a1b2c3:1", "IDL1:F:a1b2c3d4:", "IDL1:P:1234567890"] {
            XCTAssertNil(Marker(payload: payload), payload)
        }
    }
}

final class QRTests: XCTestCase {
    func testMatrixIsStandardAndStable() throws {
        let payload = Marker.anchor(session: "a1b2c3d4", step: 3, corner: .TL).payload
        let a = try XCTUnwrap(QR.matrix(payload: payload, correction: .M))
        let b = try XCTUnwrap(QR.matrix(payload: payload, correction: .M))
        XCTAssertEqual(a, b)
        XCTAssertEqual((a.size - 17) % 4, 0)
        XCTAssertTrue(a.hasFinder(row: 0, column: 0))
        XCTAssertTrue(a.hasFinder(row: 0, column: a.size - 7))
        XCTAssertTrue(a.hasFinder(row: a.size - 7, column: 0))
        XCTAssertFalse(a.hasFinder(row: a.size - 7, column: a.size - 7))
        XCTAssertEqual(QRMatrix(encoded: a.encoded), a)
        XCTAssertNil(QRMatrix(encoded: "01/10"))
        let probe = try XCTUnwrap(QR.matrix(payload: Marker.probe(k: 1).payload, correction: .H))
        XCTAssertNotEqual(probe, a)
    }
}

final class ProgramTests: XCTestCase {
    func testCheckProgramsAreValidAndCodable() throws {
        for check in Programs.check {
            XCTAssertNoThrow(try check.program.validate(), check.id)
            let data = try JSON.encoder.encode(PreparePayload(program: check.program, route: .metal))
            XCTAssertEqual(try JSON.decoder.decode(PreparePayload.self, from: data).program, check.program)
        }
        let session = "a1b2c3d4"
        for program in [Programs.alignment(session: session, signal: .hdr10pq), Programs.lowLadder(session: session, signal: .sdr709),
                        Programs.lowLadder(session: session, signal: .hdr10pq), Programs.highLadder(session: session, signal: .hdr10pq, window: 1),
                        Programs.frames(session: session, refreshHz: 24, seconds: 10)] {
            XCTAssertNoThrow(try program.validate(), program.id)
            XCTAssertLessThanOrEqual(program.durationSeconds, PatternProgram.maximumSeconds)
        }
    }

    func testLaddersProbeTheIntendedRange() {
        let hdr = Programs.highLadder(session: "a1b2c3d4", signal: .hdr10pq)
        let probes = hdr.steps.compactMap(\.probe)
        XCTAssertEqual(probes.count, 20)
        XCTAssertEqual(hdr.signal.nominal(probes.first!.dark), 100, accuracy: 1)
        XCTAssertLessThanOrEqual(hdr.signal.nominal(probes.last!.light), 10000)
        for probe in probes {
            XCTAssertGreaterThanOrEqual(probe.light - probe.dark, 3)
            XCTAssertEqual(hdr.signal.nominal(probe.light) / hdr.signal.nominal(probe.dark), 1.1, accuracy: 0.03)
        }
        XCTAssertEqual(hdr.resolvedHeadroom, hdr.signal.nominal(hdr.maximumCode) / 203, accuracy: 1e-9)
        XCTAssertEqual(Programs.highLadder(session: "a1b2c3d4", signal: .sdr709).steps.compactMap(\.probe).last?.light, 1023)
        XCTAssertTrue(Programs.lowLadder(session: "a1b2c3d4", signal: .sdr709).steps.compactMap(\.probe).allSatisfy { $0.dark == 0 })
    }

    func testValidationRejects() {
        let s = "a1b2c3d4"
        let cases: [PatternProgram] = [
            PatternProgram(id: "x", signal: .sdr709, session: s, steps: [.anchor(id: 0, dwellMs: 100)]),
            PatternProgram(id: "x", signal: .sdr709, session: "bad", steps: [.anchor(id: 0, dwellMs: 1000)]),
            PatternProgram(id: "x", signal: .sdr709, refreshHz: 120, session: s, steps: [.anchor(id: 0, dwellMs: 1000)]),
            PatternProgram(id: "x", signal: .sdr709, session: s, steps: [.anchor(id: 0, dwellMs: 1000), .black(id: 0, dwellMs: 1000)]),
            PatternProgram(id: "x", signal: .sdr709, session: s,
                           steps: [.ladder(id: 0, dwellMs: 1000, background: 0, window: 0.1, probe: Probe(k: 0, dark: 500, light: 501))]),
            PatternProgram(id: "x", signal: .sdr709, session: s,
                           steps: [.ladder(id: 0, dwellMs: 1000, background: 0, window: 0.1, probe: Probe(k: 0, dark: 500, light: 1100))]),
            PatternProgram(id: "x", signal: .sdr709, session: s, steps: (0..<30).map { .anchor(id: $0, dwellMs: 15000) }),
            PatternProgram(id: "x", signal: .sdr709, session: s, steps: [.frames(id: 0, count: 100, tiles: 1, holdFrames: 1, skip: [])]),
            PatternProgram(id: "x", signal: .sdr709, session: s, steps: [.frames(id: 0, count: 100, tiles: 4, holdFrames: 1, skip: [100])]),
            PatternProgram(id: "x", signal: .hdr10pq, session: s, headroom: 0.5, steps: [.anchor(id: 0, dwellMs: 1000)]),
        ]
        for program in cases { XCTAssertThrowsError(try program.validate()) }
    }
}

final class TimelineTests: XCTestCase {
    func testFramesAndSkip() {
        let program = Programs.frames(session: "a1b2c3d4", seconds: 10, tiles: 4, skip: [300])
        let timeline = Timeline(program: program)
        XCTAssertEqual(timeline.frameCount, 180 + 600)
        XCTAssertEqual(timeline.state(at: 0), FrameState(stepIndex: 0, counter: nil, skip: false))
        XCTAssertEqual(timeline.state(at: 180), FrameState(stepIndex: 1, counter: 0, skip: false))
        XCTAssertEqual(timeline.state(at: 480), FrameState(stepIndex: 1, counter: 300, skip: true))
        XCTAssertNil(timeline.state(at: 780))
        XCTAssertEqual(Timeline.tileCounters(newest: 5, tiles: 4, skip: []), [4, 5, 2, 3])
        XCTAssertEqual(Timeline.tileCounters(newest: 1, tiles: 4, skip: []), [0, 1, nil, nil])
        XCTAssertEqual(Timeline.tileCounters(newest: 301, tiles: 4, skip: [300]), [296, 301, 298, 299])
        let held = Timeline(program: Programs.frames(session: "a1b2c3d4", refreshHz: 60, seconds: 1, holdFrames: 2))
        XCTAssertEqual(held.state(at: 180 + 3)?.counter, 1)
    }

    func testScene() throws {
        let program = Programs.whiteBlack(session: "a1b2c3d4")
        let prepared = try PreparedProgram(program: program)
        let ladder = try XCTUnwrap(prepared.quads(at: Timeline(program: program).startFrame(ofStep: 1)))
        XCTAssertTrue(ladder.contains { $0.code == 1023 && $0.rect == Layout.window(fraction: 0.25) })
        XCTAssertTrue(ladder.contains { $0.code == 512 })
        XCTAssertEqual(ladder.filter { $0.code == Anchor.levels(.sdr709).light }.count, 4)
        for quad in ladder {
            XCTAssertGreaterThanOrEqual(quad.rect.x, 0); XCTAssertGreaterThanOrEqual(quad.rect.y, 0)
            XCTAssertLessThanOrEqual(quad.rect.maxX, Layout.width); XCTAssertLessThanOrEqual(quad.rect.maxY, Layout.height)
        }
        let black = try XCTUnwrap(prepared.quads(at: Timeline(program: program).startFrame(ofStep: 2)))
        XCTAssertEqual(black, [Quad(rect: Layout.screen, code: 0)])
        XCTAssertEqual(prepared.probeMatrices.count, 1)
    }
}

final class LayoutTests: XCTestCase {
    func testGeometry() {
        for corner in Corner.allCases {
            let a = Layout.anchorSquare(corner)
            XCTAssertTrue(a.x >= 0 && a.maxX <= Layout.width && a.y >= 0 && a.maxY <= Layout.height)
            for fraction in [0.01, 0.1, 0.25] {
                let w = Layout.window(fraction: fraction)
                XCTAssertTrue(a.maxX <= w.x || a.x >= w.maxX || a.maxY <= w.y || a.y >= w.maxY, "\(corner) overlaps \(fraction)")
            }
        }
        XCTAssertEqual(Layout.window(fraction: 1), Layout.screen)
        XCTAssertEqual(Double(Layout.window(fraction: 0.1).width * Layout.window(fraction: 0.1).height) / Double(Layout.width * Layout.height), 0.1, accuracy: 0.001)
        let placement = Layout.place(modules: 25, in: Layout.anchorSquare(.TL))
        XCTAssertEqual(placement.modulePixels % 2, 0)
        XCTAssertEqual(placement.symbol.width, 25 * placement.modulePixels)
        let tiles = Layout.tileSquares(count: 6)
        XCTAssertTrue(zip(tiles, tiles.dropFirst()).allSatisfy { $0.maxX < $1.x })
        XCTAssertLessThanOrEqual(tiles.last!.maxX, Layout.width)
    }
}

final class HomographyTests: XCTestCase {
    static let truth = [0.52, 0.03, 180, -0.02, 0.5, 120, 0.00002, -0.00001, 1.0]

    static func project(_ p: Point2) -> Point2 {
        let m = truth, w = m[6] * p.x + m[7] * p.y + m[8]
        return Point2((m[0] * p.x + m[1] * p.y + m[2]) / w, (m[3] * p.x + m[4] * p.y + m[5]) / w)
    }

    func testRecoversProjection() throws {
        let source = [Point2(0, 0), Point2(3840, 0), Point2(3840, 2160), Point2(0, 2160), Point2(1000, 700), Point2(2500, 1600)]
        let h = try XCTUnwrap(Homography(from: source, to: source.map(Self.project)))
        for p in [Point2(17, 2000), Point2(1920, 1080), Point2(3700, 90)] {
            let a = h.apply(p), b = Self.project(p)
            XCTAssertEqual(a.x, b.x, accuracy: 1e-6); XCTAssertEqual(a.y, b.y, accuracy: 1e-6)
        }
        XCTAssertNil(Homography(from: [Point2(0, 0), Point2(1, 1), Point2(2, 2), Point2(3, 3)],
                                to: [Point2(0, 0), Point2(1, 1), Point2(2, 2), Point2(3, 3)]))
    }
}

/// Renders a program step as a synthetic Bayer RAW frame seen through a projective camera.
private struct SyntheticCamera {
    let width = 2400, height = 1350, black = 512.0, white = 16383.0
    /// Display response: code → linear sensor signal (0...1 of white − black).
    let response: (Int) -> Double

    func render(_ quads: [Quad]) -> [UInt16] {
        // Rasterise the screen at half resolution, then sample it through the inverse projection.
        let sw = Layout.width / 2, sh = Layout.height / 2
        var screen = [Int16](repeating: -1, count: sw * sh)
        for quad in quads {
            let r = quad.rect.scaled(0.5)
            for y in max(r.y, 0)..<min(r.maxY, sh) {
                for x in max(r.x, 0)..<min(r.maxX, sw) { screen[y * sw + x] = Int16(quad.code) }
            }
        }
        let corners = [Point2(0, 0), Point2(3840, 0), Point2(3840, 2160), Point2(0, 2160)]
        let inverse = Homography(from: corners.map(HomographyTests.project), to: corners)!
        var levels = [Double](repeating: 0, count: 1024)
        for c in 0...1023 { levels[c] = min(response(c), 1) }
        var raw = [UInt16](repeating: UInt16(black), count: width * height)
        for y in 0..<height {
            for x in 0..<width {
                let p = inverse.apply(Point2(Double(x) + 0.5, Double(y) + 0.5))
                let sx = Int(p.x / 2), sy = Int(p.y / 2)
                guard sx >= 0, sy >= 0, sx < sw, sy < sh else { continue }
                let code = Int(screen[sy * sw + sx])
                guard code >= 0 else { continue }
                raw[y * width + x] = UInt16(black + levels[code] * (white - black))
            }
        }
        return raw
    }

    /// What Vision would report: symbol corners in sensor pixels, in a shuffled order.
    func detections(_ prepared: PreparedProgram, step: Step) -> [DetectedCode] {
        Corner.allCases.map { corner in
            let marker = Marker.anchor(session: prepared.program.session, step: step.id, corner: corner)
            let placement = Layout.place(modules: prepared.matrix(marker)!.size, in: Layout.anchorSquare(corner))
            let corners = placement.corners.map { HomographyTests.project(Point2($0.x, $0.y)) }
            return DetectedCode(payload: marker.payload, corners: [corners[2], corners[0], corners[3], corners[1]])
        }
    }
}

final class SamplingTests: XCTestCase {
    func testRegistrationAndModuleSampling() throws {
        let program = Programs.whiteBlack(session: "a1b2c3d4")
        let prepared = try PreparedProgram(program: program)
        let step = program.steps[1]
        let gain = 0.5
        let camera = SyntheticCamera(response: { gain * Signal.sdr709.nominal($0) })
        let raw = camera.render(prepared.quads(step: step, counter: nil))
        let registration = try XCTUnwrap(Registration.register(session: "a1b2c3d4", codes: camera.detections(prepared, step: step)))
        XCTAssertEqual(registration.step, 1)
        XCTAssertLessThan(registration.error, 0.01)
        let placement = try XCTUnwrap(prepared.probePlacement(step: step))
        let matrix = try XCTUnwrap(prepared.matrix(.probe(k: 0)))
        try raw.withUnsafeBufferPointer { buffer in
            let frame = BayerFrame(width: camera.width, height: camera.height, rowStride: camera.width, greenParity: 1,
                                   black: camera.black, white: camera.white, pixels: buffer)
            let samples = try XCTUnwrap(Sampler.modules(frame: frame, homography: registration.homography, placement: placement, matrix: matrix))
            let patch = PatchObservation(step: 1, exposureSeconds: 0.01, iso: 50, samples: samples, decoded: true,
                                         banding: Banding.coefficient(Sampler.quietStrip(frame: frame, homography: registration.homography, placement: placement)))
            XCTAssertEqual(patch.meanLight, gain, accuracy: 0.002)
            XCTAssertEqual(patch.meanDark, gain * Signal.sdr709.nominal(512), accuracy: 0.002)
            XCTAssertLessThan(patch.sdLight, 0.001)
            XCTAssertEqual(patch.countLight + patch.countDark, matrix.size * matrix.size)
            XCTAssertEqual(patch.saturatedFraction, 0)
            XCTAssertLessThan(patch.banding, 0.001)
            let preview = frame.preview(maxWidth: 1200)
            XCTAssertEqual(preview.scale, 2)
            XCTAssertEqual(preview.pixels.count, preview.width * preview.height)
            XCTAssertEqual(preview.pixels.max(), 255)
        }
    }

    func testRegistrationRejectsIncompleteOrForeignAnchors() throws {
        let program = Programs.whiteBlack(session: "a1b2c3d4")
        let prepared = try PreparedProgram(program: program)
        let camera = SyntheticCamera(response: { _ in 0 })
        let codes = camera.detections(prepared, step: program.steps[1])
        XCTAssertNil(Registration.register(session: "a1b2c3d4", codes: Array(codes.dropLast())))
        XCTAssertNil(Registration.register(session: "ffffffff", codes: codes))
    }

    func testBanding() {
        XCTAssertEqual(Banding.coefficient((0..<64).map { 0.5 + 0.001 * Double($0) }), 0, accuracy: 1e-9)
        XCTAssertGreaterThan(Banding.coefficient((0..<64).map { 0.5 + 0.1 * sin(Double($0)) }), Thresholds.banding)
    }
}

final class LadderTests: XCTestCase {
    let program = Programs.highLadder(session: "a1b2c3d4", signal: .hdr10pq)

    /// Observations at two exposures; the longer one saturates above `ceiling` linear.
    func observations(display: (Double) -> Double, noise: Double = 0.0005, scale: Double = 1.0 / 20000) -> [PatchObservation] {
        program.steps.compactMap { step -> [PatchObservation]? in
            guard let probe = step.probe else { return nil }
            let light = display(program.signal.nominal(probe.light)), dark = display(program.signal.nominal(probe.dark))
            return [1.0, 8.0].map { factor in
                let l = light * scale * factor, d = dark * scale * factor
                return PatchObservation(step: step.id, exposureSeconds: 0.001 * factor, iso: 50, meanLight: l, meanDark: d,
                                        sdLight: noise, sdDark: noise, countLight: 300, countDark: 300,
                                        saturatedFraction: l > Thresholds.saturationLevel ? 1 : 0, decoded: true, banding: 0)
            }
        }.flatMap { $0 }
    }

    func testFollowingDisplayHasNoClip() {
        let summary = Analysis.ladder(program: program, observations: observations(display: { $0 }))
        XCTAssertEqual(summary.mode, .high)
        XCTAssertEqual(summary.usable, 20)
        for point in summary.points { XCTAssertEqual(point.g!, 1, accuracy: 0.02) }
        XCTAssertNil(summary.knee)
        XCTAssertFalse(summary.clipFound)
        // Relative light per unit exposure is comparable across steps shot at different exposures.
        let ratios = summary.points.map { $0.relativeLight! / $0.nominalLight }
        for ratio in ratios { XCTAssertEqual(ratio / ratios[0], 1, accuracy: 1e-9) }
        XCTAssertEqual(Set(summary.points.map(\.exposureSeconds)).count, 2)
    }

    func testHardClip() throws {
        let summary = Analysis.ladder(program: program, observations: observations(display: { min($0, 1000) }))
        let clip = try XCTUnwrap(summary.clip)
        XCTAssertTrue(summary.clipFound)
        XCTAssertGreaterThanOrEqual(clip, 1000 / 1.1 - 1)
        XCTAssertLessThan(clip, 1100)
        XCTAssertEqual(summary.knee, summary.points.first { $0.nominalLight > 1000 }!.nominalDark)
        XCTAssertTrue(summary.points.filter { $0.nominalDark >= 1000 }.allSatisfy { ($0.g ?? 1) < Thresholds.clip })
    }

    func testSoftRollOff() throws {
        // Linear to 400, then compressed: output grows with exponent 0.4.
        let summary = Analysis.ladder(program: program, observations: observations(display: { $0 <= 400 ? $0 : 400 * pow($0 / 400, 0.4) }))
        let knee = try XCTUnwrap(summary.knee)
        XCTAssertGreaterThan(knee, 300); XCTAssertLessThan(knee, 420)
        XCTAssertFalse(summary.clipFound)
        XCTAssertEqual(summary.points.last!.g!, 0.4, accuracy: 0.02)
    }

    func testNoiseAndSaturationAreNotClipping() {
        let noisy = Analysis.ladder(program: program, observations: observations(display: { $0 }, noise: 1))
        XCTAssertTrue(noisy.points.allSatisfy { $0.status == .undetermined })
        XCTAssertFalse(noisy.clipFound)
        let quality = Assessment.ladder(noisy, linearity: nil, anchorsStable: true)
        XCTAssertEqual(quality.level, .invalid)

        let saturated = Analysis.ladder(program: program, observations: observations(display: { $0 }, scale: 1.0 / 10))
        XCTAssertTrue(saturated.points.allSatisfy { $0.status == .saturated })
        XCTAssertNil(Analysis.selectExposure([]))
    }

    func testLowLadder() throws {
        let low = Programs.lowLadder(session: "a1b2c3d4", signal: .sdr709)
        // Display crushes everything below 2 % of white.
        let observations = low.steps.compactMap { step -> PatchObservation? in
            guard let probe = step.probe else { return nil }
            let level = low.signal.nominal(probe.light), out = level < 0.0008 ? 0.001 : level
            return PatchObservation(step: step.id, exposureSeconds: 0.1, iso: 50, meanLight: out * 100, meanDark: 0.1,
                                    sdLight: 0.001, sdDark: 0.001, countLight: 300, countDark: 300, saturatedFraction: 0,
                                    decoded: true, banding: 0)
        }
        let summary = Analysis.ladder(program: low, observations: observations)
        XCTAssertEqual(summary.mode, .low)
        let minimum = try XCTUnwrap(summary.minimumDiscernible)
        XCTAssertGreaterThanOrEqual(minimum, 0.0008)
        let quality = Assessment.ladder(summary, linearity: nil, anchorsStable: true)
        let hdrLow = LadderSummary(mode: .low, signal: .hdr10pq, points: [], knee: nil, clip: nil, clipFound: false,
                                   minimumDiscernible: 0.05, usable: 5)
        XCTAssertEqual(Assessment.recommendations(hdrLow, quality: quality, repeatsAgree: true)?.first?.nominal, 0.05)
    }

    func testLinearity() {
        func obs(_ t: Double, _ v: Double) -> PatchObservation {
            PatchObservation(step: 1, exposureSeconds: t, iso: 50, meanLight: v, meanDark: 0.01, sdLight: 0, sdDark: 0,
                             countLight: 1, countDark: 1, saturatedFraction: 0, decoded: true, banding: 0)
        }
        XCTAssertTrue(Analysis.linearity([obs(0.001, 0.1), obs(0.002, 0.2), obs(0.004, 0.401)]).pass)
        XCTAssertFalse(Analysis.linearity([obs(0.001, 0.1), obs(0.002, 0.2), obs(0.004, 0.3)]).pass)
        XCTAssertFalse(Analysis.linearity([obs(0.001, 0.1), obs(0.002, 0.2)]).pass, "two exposures cannot show linearity")
    }

    func testRecommendationsAreGated() throws {
        let summary = Analysis.ladder(program: program, observations: observations(display: { min($0, 1000) }))
        let good = Quality(level: .relative, reasons: [])
        XCTAssertEqual(try XCTUnwrap(Assessment.recommendations(summary, quality: good, repeatsAgree: true)).first?.nominal, summary.clip)
        XCTAssertNil(Assessment.recommendations(summary, quality: good, repeatsAgree: false))
        XCTAssertNil(Assessment.recommendations(summary, quality: Quality(level: .invalid, reasons: []), repeatsAgree: true))
        let following = Analysis.ladder(program: program, observations: observations(display: { $0 }))
        XCTAssertNil(Assessment.recommendations(following, quality: good, repeatsAgree: true))
        let failedLinearity = Linearity(steps: [1], residual: 0.2, samples: 3, pass: false)
        XCTAssertEqual(Assessment.ladder(summary, linearity: failedLinearity, anchorsStable: true).level, .invalid)
        XCTAssertEqual(Assessment.ladder(summary, linearity: nil, anchorsStable: true).level, .relative)
    }
}

final class FrameTests: XCTestCase {
    /// `shown(t)` is the newest counter on screen at time t; the camera samples at `cameraRate` with a phase.
    func capture(seconds: Double = 10, cameraRate: Double = 240, shown: (Double) -> Int?) -> [FrameObservation] {
        (0..<Int(seconds * cameraRate)).map { j in
            let t = (Double(j) + 0.37) / cameraRate
            let counter = shown(t)
            return FrameObservation(time: t, maxCounter: counter, decodedTiles: counter == nil ? 0 : 4)
        }
    }

    /// Display of a source that presents one counter per refresh, with optional per-counter refresh counts.
    func display(rate: Double, holds: (Int) -> Int = { _ in 1 }) -> (Double) -> Int? {
        var starts: [Double] = [], t = 0.0
        for n in 0..<3000 { starts.append(t); t += Double(holds(n)) / rate }
        return { time in
            var lo = 0, hi = starts.count - 1
            guard time >= starts[0] else { return nil }
            while lo < hi { let mid = (lo + hi + 1) / 2; if starts[mid] <= time { lo = mid } else { hi = mid - 1 } }
            return lo
        }
    }

    func testUniform60() throws {
        let summary = Analysis.frames(capture(shown: display(rate: 60)), sourceRate: 60)
        XCTAssertEqual(try XCTUnwrap(summary.effectiveRate), 60, accuracy: 0.005)
        XCTAssertEqual(try XCTUnwrap(summary.cameraRate), 240, accuracy: 1e-6)
        XCTAssertEqual(summary.cadence, .uniform)
        XCTAssertEqual(summary.drops, 0)
        XCTAssertEqual(summary.longGaps, 0)
        XCTAssertEqual(summary.intervals.map(\.frames), [4])
        XCTAssertEqual(Assessment.frames(summary).level, .relative)
    }

    func testDistinguishes5994() throws {
        let rate = 60000.0 / 1001
        let summary = Analysis.frames(capture(shown: display(rate: rate)), sourceRate: 60)
        XCTAssertEqual(try XCTUnwrap(summary.effectiveRate), rate, accuracy: 0.005)
        XCTAssertGreaterThan(60 - summary.effectiveRate!, 0.04)
    }

    func testDropAndDuplicate() {
        // Source drop: counter 300 never shown, 299 stays for two refreshes.
        let dropped = display(rate: 60, holds: { $0 == 299 ? 2 : 1 })
        let drop = Analysis.frames(capture(shown: { t in dropped(t).map { $0 >= 300 ? $0 + 1 : $0 } }), sourceRate: 60)
        XCTAssertEqual(drop.drops, 1)
        XCTAssertEqual(drop.longGaps, 1)
        XCTAssertEqual(drop.cadence, .uniform, "one event in 600 stays within the uniform share")

        // Duplicate: counter 300 held for two refreshes, nothing skipped.
        let duplicate = Analysis.frames(capture(shown: display(rate: 60, holds: { $0 == 300 ? 2 : 1 })), sourceRate: 60)
        XCTAssertEqual(duplicate.drops, 0)
        XCTAssertEqual(duplicate.longGaps, 1)
    }

    func testPulldown32() throws {
        let summary = Analysis.frames(capture(shown: display(rate: 60, holds: { $0 % 2 == 0 ? 3 : 2 })), sourceRate: 24)
        XCTAssertEqual(summary.cadence, .pulldown32)
        XCTAssertEqual(try XCTUnwrap(summary.effectiveRate), 24, accuracy: 0.01)
        XCTAssertEqual(Set(summary.intervals.map(\.frames)), [8, 12])
        let native24 = Analysis.frames(capture(shown: display(rate: 24)), sourceRate: 24)
        XCTAssertEqual(native24.cadence, .uniform)
    }

    func testInsufficient() {
        let summary = Analysis.frames(capture(seconds: 0.02, shown: display(rate: 60)), sourceRate: 60)
        XCTAssertEqual(summary.cadence, .insufficient)
        XCTAssertEqual(Assessment.frames(summary).level, .invalid)
        XCTAssertEqual(Analysis.frames([], sourceRate: 60).cadence, .insufficient)
        let blind = Analysis.frames(capture(cameraRate: 30, shown: display(rate: 60)), sourceRate: 60)
        XCTAssertEqual(Assessment.frames(blind).level, .invalid)
    }
}

final class ResultTests: XCTestCase {
    func testResultRoundTripAndChain() throws {
        var chain = Chain()
        XCTAssertEqual(chain.missingRequired, Chain.required)
        chain.settings["画質モード"] = "シネマ"
        chain.settings["tvOSのフォーマット"] = "4K SDR"
        XCTAssertTrue(chain.missingRequired.isEmpty)
        let program = Programs.frames(session: "a1b2c3d4")
        let context = DisplayContext(chain: chain, program: program, route: .metal,
                                     camera: testCamera(), roomLighting: "消灯")
        let result = DisplayResult(sessionId: UUID(), test: .frameSequence, title: "t", context: context,
                                   quality: Quality(level: .relative, reasons: []),
                                   observations: Observations(frames: [FrameObservation(time: 0, maxCounter: nil, decodedTiles: 0)]),
                                   summary: Summary(ledger: Ledger(route: .metal)))
        let data = try JSON.encoder.encode(result)
        let decoded = try JSON.decoder.decode(DisplayResult.self, from: data)
        XCTAssertEqual(decoded.id, result.id)
        XCTAssertEqual(decoded.context, result.context)
        XCTAssertEqual(decoded.version, "display-lab/1")
        let object = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        for key in ["schemaVersion", "id", "sessionId", "createdAt", "version", "context", "quality"] { XCTAssertNotNil(object[key], key) }
    }

    func testJSONValue() throws {
        let any: [String: Any] = ["a": true, "b": 2.5, "c": ["x", NSNull()], "d": ["e": 1]]
        let value = JSONValue(any: any)
        XCTAssertEqual(value["a"], .bool(true))
        XCTAssertEqual(value["b"], .number(2.5))
        XCTAssertEqual(value["d"]?["e"], .number(1))
        XCTAssertEqual(try JSON.decoder.decode(JSONValue.self, from: JSON.encoder.encode(value)), value)
        let status = DisplayStatus(route: .metal, signal: .hdr10pq, modeSwitch: .switched, criteriaMatchingEnabled: true,
                                   eligibleForHDRPlayback: true, edrHeadroom: ["current": 1], drawableSize: [3840, 2160],
                                   maximumFramesPerSecond: 60, systemVersion: "27.0", headroom: 4, matrices: [:])
        XCTAssertEqual(try JSON.decode(DisplayStatus.self, from: try JSON.object(status)), status)
    }

    private func testCamera() -> Camera {
        Camera(model: "iPhone", lens: "広角", positionName: "視聴位置")
    }
}
