import XCTest
@testable import DenonControl

/// Replies take a while, the list of sound modes the longest.
private struct SlowHTTP: DenonHTTP {
    let avr: MockAVR
    func request(port: Int, path: String, body: Data?) async throws -> Data {
        try await Task.sleep(for: .milliseconds(String(decoding: body ?? Data(), as: UTF8.self).contains("GetSoundModeList") ? 600 : 20))
        return try await avr.request(port: port, path: path, body: body)
    }
}

/// A control port on which something gets lost, and with a receiver that works through one question or command after another.
private final class FaultyLines: DenonLines, @unchecked Sendable {
    private let inner: MockLines, lag: Duration
    private let lock = NSLock()
    private var ignored: String?, silent = false, work: Task<Void, Never>?
    init(_ avr: MockAVR, lag: Duration = .milliseconds(10)) { inner = MockLines(avr); self.lag = lag }
    private func queue(_ step: @escaping @Sendable () async -> Void) {
        lock.withLock { let before = work, lag = lag; work = Task { await before?.value; try? await Task.sleep(for: lag); await step() } }
    }
    /// The receiver neither takes nor answers what starts like this.
    func ignore(_ prefix: String?) { lock.withLock { ignored = prefix } }
    /// Nothing that the receiver says arrives.
    func silence(_ on: Bool) { lock.withLock { silent = on } }
    private func ignores(_ line: String) -> Bool { lock.withLock { ignored.map(line.hasPrefix) ?? false } }
    func open(onLine: @escaping @Sendable (String) -> Void, onClose: @escaping @Sendable () -> Void) async throws {
        await inner.open(onLine: { [self] line in if !lock.withLock({ silent }) { onLine(line) } }, onClose: onClose)
    }
    func ask(_ queries: [String]) async {
        for query in queries where !ignores(query) {
            // Questions arrive faster than they are answered.
            try? await Task.sleep(for: lag / 2)
            if Task.isCancelled { return }
            queue { [inner] in await inner.ask([query]) }
        }
    }
    func send(_ command: DenonCommand) async throws { if !ignores(try command.wire()) { queue { [inner] in try? await inner.send(command) } } }
    func close() { inner.close() }
}

/// What the amplifier screens show, against a simulated receiver.
@MainActor final class ReceiverHubTests: XCTestCase {
    private let avr = MockAVR(source: "BD")
    private lazy var lines = FaultyLines(avr)
    private let hub = AvrHub()

    private func wait(_ seconds: Double = 5, line: UInt = #line, until done: () async -> Bool) async throws {
        let start = ContinuousClock.now
        while !(await done()) {
            guard ContinuousClock.now - start < .seconds(seconds) else { return XCTFail("Took more than \(seconds) s", line: line) }
            try await Task.sleep(for: .milliseconds(20))
        }
    }

    private func setting(_ title: String) throws -> ReceiverSetting { try XCTUnwrap(ReceiverSetting.all.first { $0.title == title }) }
    private var levels: [String: Double] { hub.report.speakers.levels }

    private func connect(_ lines: FaultyLines) async throws {
        hub.connect(lines: { lines }) { [avr] in SlowHTTP(avr: avr) }
        try await wait { hub.state != nil }
    }

    /// An amplifier screen is open and has read everything.
    override func setUp() async throws {
        UserDefaults.standard.removeObject(forKey: "avrSpeakerBackups")
        try await connect(lines)
        hub.watching = true
        try await wait { hub.settingsRead }
    }

    override func tearDown() async throws {
        hub.watching = false
        hub.stop()
        UserDefaults.standard.removeObject(forKey: "avrSpeakerBackups")
    }

    func testEveryTapOnAChannelLevelCounts() async throws {
        let channel = try XCTUnwrap(hub.state?.channels.first { $0.name == "FL" })
        for _ in 0..<4 { hub.setLevel((hub.level(channel) ?? 0) + 1, of: channel) }
        XCTAssertEqual(hub.level(channel), 28)
        try await wait { hub.state?.channels.first { $0.name == "FL" }?.value == 28 }
        hub.send(.resetChannels)
        try await wait { hub.state?.channels.first { $0.name == "FL" }?.value == 24 }
        XCTAssertNil(hub.failure)
    }

    func testListsStayWhileAnotherInputIsRead() async throws {
        hub.send(.source(1, "MPLAY"))
        let start = ContinuousClock.now
        while ContinuousClock.now - start < .seconds(3) {
            XCTAssertFalse(hub.state?.modes.isEmpty ?? true)
            XCTAssertFalse(hub.state?.channels.isEmpty ?? true)
            // The receiver reports something every now and then.
            await avr.answer("SSINFAISFOR ?")
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTAssertEqual(hub.state?.zones["zone1"]?.source, "MPLAY")
        XCTAssertEqual(hub.state?.modes.first { $0.selected }?.name, "Dolby Atmos")
    }

    func testShowsOnlySettingsTheReceiverConfirms() async throws {
        let cinema = try setting("シネマEQ"), equalizer = try setting("ダイナミックEQ")
        hub.set(equalizer, "OFF")
        XCTAssertEqual(hub.token(equalizer), "OFF")
        try await wait { hub.report[equalizer] == "OFF" }
        let timer = try setting("スリープタイマー")
        hub.set(timer, "060")
        try await Task.sleep(for: .milliseconds(900))
        try await avr.command("SLP059")
        try await wait { hub.token(timer) == "059" }
        XCTAssertNil(hub.failure)
        lines.ignore("PSCINEMA EQ.")
        hub.set(cinema, "ON")
        XCTAssertEqual(hub.token(cinema), "ON")
        try await wait { hub.failure != nil }
        XCTAssertEqual(hub.token(cinema), "OFF")
        // The next input does not have it at all.
        hub.send(.source(1, "CD"))
        try await wait { hub.report[cinema] == nil }
        XCTAssertEqual(hub.token(equalizer), "OFF")
    }

    func testReadsAgainWhatAChangeMayHaveChanged() async throws {
        let equalizer = try setting("ダイナミックEQ"), offset = try setting("リファレンスレベルオフセット")
        lines.silence(true)
        try await avr.command("PSREFLEV 10")
        try await Task.sleep(for: .milliseconds(100))
        lines.silence(false)
        XCTAssertNotEqual(hub.report[offset], "10")
        hub.set(equalizer, "OFF")
        try await wait { hub.report[offset] == "10" }
    }

    func testKeepsSettingsWhileTheReceiverStartsUp() async throws {
        let known = ReceiverSetting.all.filter { hub.report[$0] != nil }.count
        lines.silence(true)
        hub.askSettings()
        try await Task.sleep(for: .seconds(3))
        XCTAssertEqual(ReceiverSetting.all.filter { hub.report[$0] != nil }.count, known)
    }

    func testWaitsForAReceiverThatAnswersLate() async throws {
        hub.stop()
        // An AVC-A110 needs 5.3 s for all questions.
        try await connect(FaultyLines(avr, lag: .milliseconds(120)))
        let equalizer = try setting("ダイナミックEQ")
        try await wait { hub.report[equalizer] == "ON" }
        XCTAssertFalse(hub.settingsRead)
        hub.set(equalizer, "OFF")
        try await wait(10) { hub.settingsRead }
        XCTAssertEqual(hub.token(equalizer), "OFF")
        XCTAssertNil(hub.failure)
        XCTAssertEqual(ReceiverSetting.all.filter { hub.report[$0] == nil }.map(\.title), [])
    }

    func testMeasurementReadsAndWritesWithoutTheScreen() async throws {
        hub.watching = false
        let setup = try await hub.setup()
        XCTAssertEqual((setup["speakers"] as? [String: [String: Double]])?["SW"], ["distance": 3, "level": 0])
        XCTAssertEqual((setup["settings"] as? [String: String])?["ダイナミックEQ"], "オン")
        try await hub.applySetup(distances: ["SW": 3.4], levels: ["SW": -1.5])
        XCTAssertEqual(hub.report.speakers.distances["SW"], 340)
        XCTAssertEqual(levels["SW"], -1.5)
        XCTAssertEqual(hub.earlierSpeakers.count, 1)
    }

    func testAsksAgainAfterAnotherInput() async throws {
        let equalizer = try setting("MultEQ XT32")
        lines.silence(true)
        try await avr.command("PSMULTEQ:OFF")
        try await Task.sleep(for: .milliseconds(100))
        lines.silence(false)
        XCTAssertEqual(hub.report[equalizer], "AUDYSSEY")
        hub.send(.source(1, "CD"))
        try await wait { hub.report[equalizer] == "OFF" }
    }

    func testGoesBackToAnySetupBeforeAChange() async throws {
        hub.change([.distance("SW", 340)])
        try await wait { hub.report.speakers.distances["SW"] == 340 && !hub.writingSpeakers }
        // Audyssey runs on the receiver.
        for line in ["SSLEVFL 48", "SSLEVC 535", "SSSDESW 0412"] { try await avr.command(line) }
        try await wait { levels["C"] == 3.5 }
        hub.change([.level("FL", -1.5)])
        try await wait { levels["FL"] == -1.5 && !hub.writingSpeakers }
        XCTAssertEqual(hub.earlierSpeakers.map { $0.setup.levels["C"] }, [3.5, 0])

        // Back to the calibration, not to the time before it.
        hub.restoreSpeakers(hub.earlierSpeakers[0])
        try await wait { levels["FL"] == -2 && !hub.writingSpeakers }
        XCTAssertEqual(hub.report.speakers.distances["SW"], 412)
        // The restore itself can be undone, and so can everything before it.
        XCTAssertEqual(hub.earlierSpeakers.map { $0.setup.levels["FL"] }, [-1.5, 0])

        // The answer to a change gets lost.
        lines.silence(true)
        hub.change([.level("C", 1)])
        try await wait { hub.failure != nil }
        lines.silence(false)
        hub.askSettings()
        try await wait { levels["C"] == 1 }
        XCTAssertTrue(hub.earlierSpeakers.contains { $0.setup.levels["C"] == 3.5 && $0.setup.levels["FL"] == -2 })
    }
}
