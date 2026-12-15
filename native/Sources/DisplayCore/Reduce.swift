import Foundation

/// Named thresholds. Initial values; tuned after the on-device checks.
public enum Thresholds {
    /// A patch is unusable when more than this fraction of its samples exceed `saturationLevel`.
    public static let saturatedFraction = 0.01
    public static let saturationLevel = 0.95
    /// Linear signal below which an exposure is not used for linearity.
    public static let minimumSignal = 0.05
    public static let dPrime = 3.0
    public static let knee = 0.8
    public static let clip = 0.1
    public static let linearity = 0.05
    public static let banding = 0.05
}

// MARK: - Observations

/// One ladder step at one exposure. Linear values are black-subtracted and normalised to (white − black).
public struct PatchObservation: Codable, Equatable, Sendable {
    public var step: Int
    public var exposureSeconds: Double
    public var iso: Double
    public var meanLight: Double
    public var meanDark: Double
    public var sdLight: Double
    public var sdDark: Double
    public var countLight: Int
    public var countDark: Int
    public var saturatedFraction: Double
    public var decoded: Bool
    public var banding: Double

    public init(step: Int, exposureSeconds: Double, iso: Double, samples: ModuleSamples, decoded: Bool, banding: Double) {
        self.step = step
        self.exposureSeconds = exposureSeconds
        self.iso = iso
        (meanLight, sdLight) = Statistics.meanSD(samples.light)
        (meanDark, sdDark) = Statistics.meanSD(samples.dark)
        countLight = samples.light.count
        countDark = samples.dark.count
        saturatedFraction = samples.total > 0 ? Double(samples.saturated) / Double(samples.total) : 0
        self.decoded = decoded
        self.banding = banding
    }

    public init(step: Int, exposureSeconds: Double, iso: Double, meanLight: Double, meanDark: Double, sdLight: Double,
                sdDark: Double, countLight: Int, countDark: Int, saturatedFraction: Double, decoded: Bool, banding: Double) {
        self.step = step
        self.exposureSeconds = exposureSeconds
        self.iso = iso
        self.meanLight = meanLight
        self.meanDark = meanDark
        self.sdLight = sdLight
        self.sdDark = sdDark
        self.countLight = countLight
        self.countDark = countDark
        self.saturatedFraction = saturatedFraction
        self.decoded = decoded
        self.banding = banding
    }

    /// Exposure scale; dividing a linear value by it gives a relative luminance.
    public var exposure: Double { exposureSeconds * iso }
}

public struct RegionObservation: Codable, Equatable, Sendable {
    public var step: Int
    public var region: String
    public var exposureSeconds: Double
    public var iso: Double
    public var mean: Double
    public var sd: Double
    public var count: Int
    public var saturatedFraction: Double

    public init(step: Int, region: String, exposureSeconds: Double, iso: Double, samples: [Double]) {
        self.step = step
        self.region = region
        self.exposureSeconds = exposureSeconds
        self.iso = iso
        (mean, sd) = Statistics.meanSD(samples)
        count = samples.count
        saturatedFraction = samples.isEmpty ? 0 : Double(samples.filter { $0 > Thresholds.saturationLevel }.count) / Double(samples.count)
    }
}

public struct FrameObservation: Codable, Equatable, Sendable {
    /// Seconds on the camera's own clock.
    public var time: Double
    public var maxCounter: Int?
    public var decodedTiles: Int

    public init(time: Double, maxCounter: Int?, decodedTiles: Int) {
        self.time = time
        self.maxCounter = maxCounter
        self.decodedTiles = decodedTiles
    }
}

public enum Statistics {
    public static func meanSD(_ values: [Double]) -> (Double, Double) {
        guard !values.isEmpty else { return (0, 0) }
        let mean = values.reduce(0, +) / Double(values.count)
        guard values.count > 1 else { return (mean, 0) }
        let variance = values.reduce(0) { $0 + pow($1 - mean, 2) } / Double(values.count - 1)
        return (mean, variance.squareRoot())
    }

    public static func median(_ values: [Double]) -> Double? {
        guard !values.isEmpty else { return nil }
        let sorted = values.sorted(), mid = sorted.count / 2
        return sorted.count % 2 == 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
    }

    /// Least-squares slope of y on x.
    public static func slope(x: [Double], y: [Double]) -> Double? {
        let n = Double(x.count)
        guard x.count >= 2, x.count == y.count else { return nil }
        let mx = x.reduce(0, +) / n, my = y.reduce(0, +) / n
        let sxx = x.reduce(0) { $0 + pow($1 - mx, 2) }
        guard sxx > 0 else { return nil }
        return zip(x, y).reduce(0) { $0 + ($1.0 - mx) * ($1.1 - my) } / sxx
    }
}

// MARK: - Ladder

public enum PointStatus: String, Codable, Sendable {
    case ok
    /// The camera noise could not have revealed the expected difference.
    case undetermined
    case saturated
    case banding
    case noData
}

public struct LadderPoint: Codable, Equatable, Sendable {
    public var step: Int
    public var dark: Int
    public var light: Int
    public var nominalDark: Double
    public var nominalLight: Double
    public var exposureSeconds: Double?
    public var iso: Double?
    public var rho: Double?
    public var dPrime: Double?
    public var g: Double?
    public var decoded: Bool
    public var status: PointStatus
    /// Linear light of the light modules per unit exposure. Comparable across steps of one session.
    public var relativeLight: Double?
}

public enum LadderMode: String, Codable, Sendable {
    /// Probes (L, r·L): highlight compression and clipping.
    case high
    /// Probes (black, L): shadow crush.
    case low
}

public struct LadderSummary: Codable, Equatable, Sendable {
    public var mode: LadderMode
    public var signal: Signal
    public var points: [LadderPoint]
    /// Nominal level (probe dark side) where g first falls below `Thresholds.knee`.
    public var knee: Double?
    /// Nominal level from which g stays below `Thresholds.clip`. nil with `clipFound == false` means no clip point.
    public var clip: Double?
    public var clipFound: Bool
    /// Low mode: lowest nominal level distinguishable from black.
    public var minimumDiscernible: Double?
    public var usable: Int
}

public struct Linearity: Codable, Equatable, Sendable {
    public var steps: [Int]
    /// Largest relative deviation of (linear value ÷ exposure) from its mean.
    public var residual: Double?
    public var samples: Int
    public var pass: Bool
}

// MARK: - Frames

public enum Cadence: String, Codable, Sendable {
    case uniform
    case pulldown32
    case irregular
    case insufficient
}

public struct IntervalBin: Codable, Equatable, Sendable {
    /// Interval in camera frames.
    public var frames: Int
    public var count: Int
}

public struct FrameSummary: Codable, Equatable, Sendable {
    public var sourceRate: Double
    public var cameraRate: Double?
    /// New frames per second as delivered to the screen.
    public var effectiveRate: Double?
    public var firstCounter: Int?
    public var lastCounter: Int?
    public var intervals: [IntervalBin]
    /// Counters that appeared together with the next one.
    public var drops: Int
    /// Intervals of at least 1.5 expected periods.
    public var longGaps: Int
    public var cadence: Cadence
    public var decodeFailureRate: Double
}

// MARK: - Analysis

public enum Analysis {
    /// The unsaturated exposure with the largest light signal.
    public static func selectExposure(_ observations: [PatchObservation]) -> PatchObservation? {
        observations.filter { $0.saturatedFraction <= Thresholds.saturatedFraction }.max { $0.meanLight < $1.meanLight }
    }

    public static func ladder(program: PatternProgram, observations: [PatchObservation]) -> LadderSummary {
        let probes = program.steps.compactMap { step in step.probe.map { (step.id, $0) } }
        let mode: LadderMode = probes.allSatisfy { $0.1.dark == 0 } ? .low : .high
        var points: [LadderPoint] = probes.map { id, probe in
            point(step: id, probe: probe, signal: program.signal, mode: mode, observations: observations.filter { $0.step == id })
        }
        points.sort { mode == .high ? $0.nominalDark < $1.nominalDark : $0.nominalLight < $1.nominalLight }
        let usable = points.filter { $0.status == .ok }
        var summary = LadderSummary(mode: mode, signal: program.signal, points: points, knee: nil, clip: nil,
                                    clipFound: false, minimumDiscernible: nil, usable: usable.count)
        switch mode {
        case .high:
            summary.knee = usable.first { ($0.g ?? 1) < Thresholds.knee }?.nominalDark
            // The clip point is the first level after which g never recovers above the threshold.
            let start = (usable.lastIndex { ($0.g ?? 1) >= Thresholds.clip }).map { $0 + 1 } ?? 0
            if start < usable.count {
                summary.clip = usable[start].nominalDark
                summary.clipFound = true
            }
        case .low:
            summary.minimumDiscernible = usable.first { ($0.dPrime ?? 0) >= Thresholds.dPrime }?.nominalLight
        }
        return summary
    }

    static func point(step: Int, probe: Probe, signal: Signal, mode: LadderMode, observations: [PatchObservation]) -> LadderPoint {
        var point = LadderPoint(step: step, dark: probe.dark, light: probe.light, nominalDark: signal.nominal(probe.dark),
                                nominalLight: signal.nominal(probe.light), exposureSeconds: nil, iso: nil, rho: nil,
                                dPrime: nil, g: nil, decoded: observations.contains { $0.decoded }, status: .noData,
                                relativeLight: nil)
        guard !observations.isEmpty else { return point }
        guard let best = selectExposure(observations) else {
            point.status = .saturated
            return point
        }
        point.exposureSeconds = best.exposureSeconds
        point.iso = best.iso
        point.relativeLight = best.exposure > 0 ? best.meanLight / best.exposure : nil
        guard best.banding <= Thresholds.banding else {
            point.status = .banding
            return point
        }
        let sigma = ((best.sdLight * best.sdLight + best.sdDark * best.sdDark) / 2).squareRoot()
        let difference = best.meanLight - best.meanDark
        point.dPrime = sigma > 0 ? min(difference / sigma, 1000) : (difference > 0 ? 1000 : 0)
        if best.meanDark > 0 { point.rho = best.meanLight / best.meanDark }
        switch mode {
        case .low:
            point.status = .ok
        case .high:
            let r = point.nominalLight / point.nominalDark
            // Whether the expected difference, had the display followed the signal, would have stood out of the noise.
            let detectable = sigma > 0 ? best.meanDark * (r - 1) / sigma : .infinity
            guard let rho = point.rho, rho > 0, r > 1, detectable >= Thresholds.dPrime else {
                point.status = .undetermined
                return point
            }
            point.g = log(rho) / log(r)
            point.status = .ok
        }
        return point
    }

    public static func linearity(_ observations: [PatchObservation]) -> Linearity {
        var worst: Double?, samples = 0, steps: [Int] = []
        for step in Set(observations.map(\.step)).sorted() {
            let usable = observations.filter {
                $0.step == step && $0.saturatedFraction <= Thresholds.saturatedFraction && $0.meanLight >= Thresholds.minimumSignal
                    && $0.exposure > 0
            }
            guard Set(usable.map(\.exposure)).count >= 3 else { continue }
            let values = usable.map { $0.meanLight / $0.exposure }
            let mean = values.reduce(0, +) / Double(values.count)
            let residual = values.map { abs($0 / mean - 1) }.max() ?? 0
            worst = max(worst ?? 0, residual)
            samples += values.count
            steps.append(step)
        }
        return Linearity(steps: steps, residual: worst, samples: samples, pass: worst.map { $0 <= Thresholds.linearity } ?? false)
    }

    public static func frames(_ observations: [FrameObservation], sourceRate: Double) -> FrameSummary {
        let sorted = observations.sorted { $0.time < $1.time }
        let diffs = zip(sorted.dropFirst(), sorted).map { $0.time - $1.time }.filter { $0 > 0 }
        let period = Statistics.median(diffs)
        var summary = FrameSummary(sourceRate: sourceRate, cameraRate: period.map { 1 / $0 }, effectiveRate: nil,
                                   firstCounter: nil, lastCounter: nil, intervals: [], drops: 0, longGaps: 0,
                                   cadence: .insufficient, decodeFailureRate: 0)
        guard let first = sorted.firstIndex(where: { $0.maxCounter != nil }),
              let last = sorted.lastIndex(where: { $0.maxCounter != nil }), let period else { return summary }
        let active = sorted[first...last]
        summary.decodeFailureRate = Double(active.filter { $0.decodedTiles == 0 }.count) / Double(active.count)
        var appearance: [(Int, Double)] = [], newest = active.first!.maxCounter!
        summary.firstCounter = newest
        for observation in active {
            guard let counter = observation.maxCounter, counter > newest else { continue }
            for n in (newest + 1)...counter { appearance.append((n, observation.time)) }
            newest = counter
        }
        summary.lastCounter = newest
        guard appearance.count >= 10 else { return summary }
        if let s = Statistics.slope(x: appearance.map { $0.1 }, y: appearance.map { Double($0.0) }) { summary.effectiveRate = s }
        let intervals = zip(appearance.dropFirst(), appearance).map { Int((($0.1 - $1.1) / period).rounded()) }
        let counts = Dictionary(intervals.map { ($0, 1) }, uniquingKeysWith: +)
        summary.intervals = counts.keys.sorted().map { IntervalBin(frames: $0, count: counts[$0]!) }
        let expected = (1 / period) / sourceRate
        summary.drops = intervals.filter { $0 == 0 }.count
        summary.longGaps = intervals.filter { Double($0) >= 1.5 * expected }.count
        let n = Double(intervals.count)
        let near = { (target: Double) in intervals.filter { abs(Double($0) - target) <= 1 } }
        if Double(near(expected).count) / n >= 0.95 {
            summary.cadence = .uniform
        } else {
            let long = near(expected * 1.2).count, short = near(expected * 0.8).count
            if Double(long + short) / n >= 0.95, Double(long) / n >= 0.3, Double(short) / n >= 0.3 {
                summary.cadence = .pulldown32
            } else {
                summary.cadence = .irregular
            }
        }
        return summary
    }
}
