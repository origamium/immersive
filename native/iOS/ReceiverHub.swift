import AcousticTransport
import DenonControl
import Network
import SwiftUI

/// The receiver is controlled from the iPhone directly.
@MainActor final class AvrHub: ObservableObject {
    static let shared = AvrHub()

    @Published var host = UserDefaults.standard.string(forKey: "avrHost") ?? ""
    @Published private(set) var running = false
    @Published private(set) var connecting = false
    /// False while a connected AVR stops answering the poll.
    @Published private(set) var reachable = false
    @Published private(set) var status = ""
    @Published private(set) var state: ReceiverState?
    /// The slow list of sound modes is being read again.
    @Published private(set) var refreshing = false
    @Published private(set) var measuring = false
    /// An operation the receiver did not take.
    @Published var failure: String?
    private(set) var controller: ReceiverController?
    private var openLines: (() throws -> any DenonLines)?
    private var poll: Task<Void, Never>?
    private var nudging: Task<Void, Never>?

    private var receiverID: String {
        if let id = UserDefaults.standard.string(forKey: "avrReceiverID") { return id }
        let id = UUID().uuidString.lowercased()
        UserDefaults.standard.set(id, forKey: "avrReceiverID")
        return id
    }

    func notice(_ text: String) { status = text }

    func start() {
        let host = host.trimmingCharacters(in: .whitespaces)
        guard !host.isEmpty else { status = "AVRのIPアドレスかホスト名を入力してください"; return }
        connect(lines: { try DenonSession(host: host) }) {
            let http = try DenonHTTPTransport(host: host)
            // Connected only once the AVR has actually answered.
            _ = try await DenonClient(http: http).read("get_friendly_name")
            UserDefaults.standard.set(host, forKey: "avrHost")
            UserDefaults.standard.set(true, forKey: "avrRunning")
            return http
        }
    }

    /// `-mockAVR <input>` at launch: the screens without a receiver.
    func startSimulator(input: String) {
        let mock = MockAVR(source: input)
        connect(lines: { MockLines(mock) }) { mock }
    }

    func connect(lines: @escaping () throws -> any DenonLines, _ open: @escaping () async throws -> any DenonHTTP) {
        guard !connecting, !running else { return }
        connecting = true
        status = "AVRに接続しています"
        Task {
            defer { connecting = false }
            do {
                let http = try await open()
                let directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                    .appendingPathComponent("Receivers/\(receiverID)", isDirectory: true)
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                let controller = try ReceiverController(client: DenonClient(http: http), journalURL: directory.appendingPathComponent("journal.json"))
                self.controller = controller
                openLines = lines
                running = true
                reachable = true
                status = ""
                poll = Task { await watch(controller) }
                if holders > 0 { openSession() }
            } catch {
                status = "AVRに接続できません。\(error.localizedDescription)"
            }
        }
    }

    /// Reconnects at launch if the user was connected when the app last ran.
    func resume() {
        if UserDefaults.standard.bool(forKey: "avrRunning"), !host.isEmpty { start() }
    }

    func stop() {
        poll?.cancel()
        poll = nil
        nudging?.cancel()
        nudging = nil
        due = nil
        wanted = [:]
        closeSession()
        if let controller { Task { await controller.shutdown() } }
        controller = nil
        openLines = nil
        state = nil
        report = ReceiverReport()
        running = false
        reachable = false
        UserDefaults.standard.set(false, forKey: "avrRunning")
        status = ""
    }

    // MARK: State

    /// What changes while listening is read often; the whole state, which takes the receiver two seconds, only now and then.
    private func watch(_ controller: ReceiverController) async {
        var complete = ContinuousClock.now, first = true
        while !Task.isCancelled {
            let due = first || ContinuousClock.now - complete > .seconds(30)
            if due { complete = .now; first = false }
            await read(controller, all: due)
            try? await Task.sleep(for: .seconds(watching ? 2 : 5))
        }
    }

    private func read(_ controller: ReceiverController, all: Bool) async {
        if all { refreshing = true }
        defer { if all { refreshing = false } }
        let next = all ? await controller.refresh() : await controller.refreshLive()
        let active = await controller.measurementStatus() != nil
        guard !Task.isCancelled, self.controller === controller else { return }
        if active != measuring { measuring = active }
        let answers = DenonClient.liveMethods.contains { next.errors[$0] == nil }
        if answers != reachable {
            reachable = answers
            status = answers ? "" : "AVRと通信できません。応答があるまで再試行します"
        }
        let before = state
        if next.revision != state?.revision { state = next }
        // Another input or mode has a list of modes and settings of its own.
        guard let before, before.signal.soundMode != next.signal.soundMode || before.zones["zone1"]?.source != next.zones["zone1"]?.source || before.zones["zone1"]?.power != next.zones["zone1"]?.power else { return }
        settingsRead = false
        askSettings()
        if !all { await read(controller, all: true) }
    }

    /// Whether everything has to be read again, or only what changes often. nil when nothing has to.
    private var due: Bool?

    /// Reads again soon, once, however many changes arrive together. One read is never cut short by the next.
    private func nudge(all: Bool = false) {
        guard let controller else { return }
        due = all || due == true
        guard nudging == nil else { return }
        nudging = Task {
            while due != nil {
                try? await Task.sleep(for: .milliseconds(150))
                guard !Task.isCancelled else { return }
                let all = due == true
                due = nil
                await read(controller, all: all)
                guard !Task.isCancelled else { return }
            }
            nudging = nil
        }
    }

    // MARK: Operations

    func send(_ command: DenonCommand) {
        guard let controller else { return }
        Task {
            do {
                try await controller.control(command)
                // A new mode is reported only after switching.
                if command.changesMode { try? await Task.sleep(for: .seconds(1)) }
            } catch {
                failure = error.localizedDescription
            }
            nudge(all: command.changesMode)
        }
    }

    /// What was chosen here and the receiver has not reported yet, by zone or channel.
    @Published private var wanted: [String: Double] = [:]
    private var sending: Set<String> = []

    func volume(_ zone: Int) -> Double? { wanted["zone\(zone)"] ?? state?.zones["zone\(zone)"]?.volume }

    func setVolume(_ value: Double, zone: Int = 1) {
        if value != volume(zone) { follow("zone\(zone)", to: value) { .volume(zone, $0) } }
    }

    /// Half decibels, with 24 for 0 dB.
    func level(_ channel: ReceiverChannel) -> Int? { wanted[channel.name].map { Int($0) } ?? channel.value }

    func setLevel(_ value: Int, of channel: ReceiverChannel) { follow(channel.name, to: Double(value)) { .channel(channel.name, Int($0)) } }

    /// Follows a finger: at most one command is on its way, and the last value always arrives.
    private func follow(_ key: String, to value: Double, _ command: @escaping (Double) -> DenonCommand) {
        guard let controller else { return }
        wanted[key] = value
        guard sending.insert(key).inserted else { return }
        Task {
            defer { sending.remove(key) }
            while let value = wanted[key] {
                do { try await controller.control(command(value)) } catch {
                    failure = error.localizedDescription
                    wanted[key] = nil
                    break
                }
                try? await Task.sleep(for: .milliseconds(120))
                guard wanted[key] == value else { continue }
                await read(controller, all: false)
                if wanted[key] == value { wanted[key] = nil }
            }
        }
    }

    // MARK: Control port

    enum Session: Equatable { case closed, opening, open, failed(String) }
    @Published private(set) var session = Session.closed
    @Published private(set) var report = ReceiverReport()
    private var lines: (any DenonLines)?
    private var received: [String] = []

    /// The control port takes one client, so it is held only while a screen or a measurement needs it.
    private var holders = 0 {
        didSet { if holders > 0, oldValue == 0 { openSession() } else if holders == 0 { closeSession() } }
    }

    /// The amplifier screen is on.
    var watching = false {
        didSet {
            guard watching != oldValue else { return }
            holders += watching ? 1 : -1
            if watching { nudge() }
        }
    }

    func openSession() {
        guard running, lines == nil, let openLines else { return }
        session = .opening
        do {
            let lines = try openLines()
            self.lines = lines
            Task {
                do {
                    try await lines.open(onLine: { line in
                        // The main queue keeps the order of the lines.
                        DispatchQueue.main.async { MainActor.assumeIsolated { self.receive(line, from: lines) } }
                    }, onClose: {
                        DispatchQueue.main.async { MainActor.assumeIsolated { self.dropped(lines) } }
                    })
                    guard self.lines === lines else { return }
                    session = .open
                    settingsRead = false
                    askSettings()
                } catch {
                    guard self.lines === lines else { return }
                    self.lines = nil
                    session = .failed(error.localizedDescription)
                }
            }
        } catch {
            session = .failed(error.localizedDescription)
        }
    }

    private func closeSession() {
        asking?.cancel()
        asking = nil
        lines?.close()
        lines = nil
        session = .closed
        chosen = [:]
    }

    /// Reads everything the control port reports. nil once that is done.
    private var asking: Task<Void, Never>?
    /// The receiver has answered for every setting that the present input and mode have.
    @Published private(set) var settingsRead = false
    /// When the receiver last said something.
    private var heard = ContinuousClock.now

    /// Asks for everything, and forgets the settings that stay without an answer.
    func askSettings(restart: Bool = true) {
        guard session == .open, restart || asking == nil, let lines else { return }
        asking?.cancel()
        report.startRound()
        let start = ContinuousClock.now
        asking = Task {
            await lines.ask(ReceiverReport.queries + ReceiverSpeakerSetup.queries)
            await settled()
            guard !Task.isCancelled else { return }
            // Without any answer the receiver is still starting up.
            if heard > start {
                report.endRound()
                settingsRead = true
            }
            asking = nil
        }
    }

    /// Asks for what one screen shows. The receiver may not say by itself what else a change has changed.
    func ask(_ queries: [String]) async { if session == .open { await lines?.ask(Array(Set(queries))) } }

    /// Returns once `done`, or when the receiver has nothing more to say. An AVC-A110 answers one question within 0.2 s, but all of them
    /// only after 5 s and not in their order. Meanwhile it is never silent for more than 0.2 s.
    private func settled(after least: Duration = .seconds(1), until done: () -> Bool = { false }) async {
        let start = ContinuousClock.now
        while !Task.isCancelled, !done(), ContinuousClock.now - start < .seconds(20) {
            if ContinuousClock.now - start > least, ContinuousClock.now - heard > .seconds(1) { return }
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    private func dropped(_ closed: any DenonLines) {
        guard lines === closed else { return }
        asking?.cancel()
        asking = nil
        lines = nil
        session = .opening
        Task {
            try? await Task.sleep(for: .seconds(3))
            if holders > 0 { openSession() }
        }
    }

    private func receive(_ line: String, from source: any DenonLines) {
        guard lines === source else { return }
        heard = .now
        // A reply comes as many lines; the screen needs to know once.
        if received.isEmpty {
            Task {
                try? await Task.sleep(for: .milliseconds(80))
                var next = report, changed = false
                for line in received where !next.apply(line) || line.hasPrefix("SSINF") { changed = true }
                received = []
                report = next
                if changed { nudge() }
            }
        }
        received.append(line)
    }

    /// Settings that were chosen here and that the receiver has not confirmed yet.
    @Published private var chosen: [String: String] = [:]

    func token(_ setting: ReceiverSetting) -> String? { chosen[setting.id] ?? report[setting] }

    /// Shows the value at once, and after a moment what the receiver reports.
    func set(_ setting: ReceiverSetting, _ token: String) {
        guard let controller, let lines, let line = setting.wire(token) else { return }
        let before = report[setting]
        chosen[setting.id] = token
        Task {
            do {
                try await controller.control(.setting(line), over: lines)
                try? await Task.sleep(for: .milliseconds(500))
                guard chosen[setting.id] == token else { return }
                await ask(setting.group.queries)
                // Switching takes some settings a moment.
                await settled(after: .seconds(3)) { report[setting] == token || chosen[setting.id] != token }
                guard chosen[setting.id] == token else { return }
                // Any other value is progress: the sleep timer already counts down.
                if session == .open, before != token, report[setting] == before { failure = "「\(setting.title)」は、いまの入力やサウンドモードでは変更できません。" }
            } catch {
                failure = error.localizedDescription
            }
            if chosen[setting.id] == token { chosen[setting.id] = nil }
        }
    }

    // MARK: Speaker setup

    /// The setup as it was before a series of changes made here.
    struct SpeakerBackup: Codable, Equatable {
        var date: Date
        var setup: ReceiverSpeakerSetup
        /// What the changes have led to so far.
        var left: ReceiverSpeakerSetup
    }

    /// The newest first.
    @Published private var speakerBackups = UserDefaults.standard.data(forKey: "avrSpeakerBackups").flatMap { try? JSONDecoder().decode([SpeakerBackup].self, from: $0) } ?? [] {
        didSet { UserDefaults.standard.set(try? JSONEncoder().encode(speakerBackups), forKey: "avrSpeakerBackups") }
    }
    /// Earlier setups that differ from the present one.
    var earlierSpeakers: [SpeakerBackup] { speakerBackups.filter { !report.speakers.changes(to: $0.setup).isEmpty } }
    @Published private(set) var writingSpeakers = false

    func change(_ changes: [ReceiverSpeakerSetup.Change]) {
        Task { do { try await write(changes) } catch { failure = error.localizedDescription } }
    }

    /// A new series starts after a calibration or another change that was not made here.
    private func write(_ changes: [ReceiverSpeakerSetup.Change], newSeries: Bool = false) async throws {
        guard !changes.isEmpty else { return }
        guard let controller, let lines else { throw DenonError.transport("AVアンプに接続していません") }
        guard !writingSpeakers else { throw DenonError.busy("スピーカーの構成を書き込んでいる途中です") }
        for case .distance(_, let hundredths) in changes where hundredths > report.speakers.longestDistance {
            throw DenonError.invalid("距離は0〜\(report.speakers.distanceInFeet ? "60 ft" : "18 m")です")
        }
        if newSeries || speakerBackups.first?.left != report.speakers {
            speakerBackups = Array(([SpeakerBackup(date: Date(), setup: report.speakers, left: report.speakers)] + speakerBackups).prefix(8))
        }
        writingSpeakers = true
        defer {
            writingSpeakers = false
            speakerBackups[0].left = report.speakers
        }
        var target = report.speakers
        for change in changes {
            _ = target.apply(try change.wire())
            try await controller.control(.speakers(change), over: lines)
            try await Task.sleep(for: .milliseconds(120))
        }
        try await Task.sleep(for: .milliseconds(400))
        await lines.ask(Array(Set(changes.map(\.query))))
        await settled(after: .seconds(3)) { report.speakers.changes(to: target).isEmpty }
        guard report.speakers.changes(to: target).isEmpty else { throw DenonError.transport("一部のスピーカー設定をAVアンプが受け付けませんでした。") }
    }

    /// The present setup is kept as well, so this can be undone.
    func restoreSpeakers(_ backup: SpeakerBackup) {
        Task { do { try await write(report.speakers.changes(to: backup.setup), newSeries: true) } catch { failure = error.localizedDescription } }
    }

    // MARK: Measurement

    /// What the receiver is doing right now. nil without a receiver.
    func playing() async -> [String: Any]? {
        guard reachable, let controller else { return nil }
        let state = await controller.refreshLive(), zone = state.zones["zone1"], signal = state.signal
        let active = state.grid("get_active_speaker").joined().compactMap { $0 }.filter(\.active).map(\.name)
        let values: [String: Any?] = ["on": zone?.power == "ON", "muted": zone?.muted == true, "volume": zone?.volume, "source": zone?.source, "soundMode": signal.soundMode,
                                      "format": signal.format, "carrier": signal.carrier, "sampleRate": signal.sampleRate, "channels": signal.channels, "speakers": active]
        return values.compactMapValues { $0 }
    }

    /// Runs `body` with the control port open and everything read. While the port is open, the receiver reports changes by itself.
    private func withSetup<T>(again: Bool = false, _ body: () async throws -> T) async throws -> T {
        guard running else { throw DenonError.transport("AVアンプに接続していません") }
        holders += 1
        // A search for the best distance reads, listens and writes in turns; the port stays open in between.
        defer { Task { try? await Task.sleep(for: .seconds(30)); holders -= 1 } }
        if case .failed = session { openSession() }
        for _ in 0..<50 where session == .opening { try await Task.sleep(for: .milliseconds(100)) }
        if again { askSettings(restart: false) }
        while let asking { await asking.value }
        if case .failed(let reason) = session { throw DenonError.transport(reason) }
        guard session == .open, !report.speakers.levels.isEmpty else { throw DenonError.transport("AVアンプの設定を読めません") }
        return try await body()
    }

    /// Distance [m], level [dB] and crossover [Hz] per loudspeaker, and every other setting in words.
    func setup() async throws -> [String: Any] {
        try await withSetup(again: true) {
            let setup = report.speakers, unit = setup.distanceInFeet ? 0.3048 : 1
            let speakers = setup.installed.flatMap(\.channels).map { channel -> (String, [String: Double]) in
                let values = ["distance": setup.distances[channel].map { Double($0) / 100 * unit }, "level": setup.levels[channel], "crossover": setup.crossover(of: channel).map(Double.init)]
                return (channel, values.compactMapValues { $0 })
            }
            let settings = ReceiverSetting.all.compactMap { setting in report[setting].flatMap { setting.text($0) }.map { (setting.title, $0) } }
            return ["speakers": Dictionary(uniqueKeysWithValues: speakers), "settings": Dictionary(settings) { $1 }]
        }
    }

    /// Writes distances [m] and levels [dB] in the steps the receiver takes. The setup before the first change stays available under 「スピーカーの構成」.
    func applySetup(distances: [String: Double], levels: [String: Double]) async throws {
        try await withSetup {
            let unit = report.speakers.distanceInFeet ? 0.3048 : 1
            try await write(distances.sorted { $0.key < $1.key }.map { .distance($0.key, Int(($0.value / unit * 100).rounded())) }
                + levels.sorted { $0.key < $1.key }.map { .level($0.key, ($0.value * 2).rounded() / 2) })
            // The sound needs a moment to settle before it is measured.
            try await Task.sleep(for: .seconds(1))
        }
    }
}

private extension DenonCommand {
    var changesMode: Bool {
        switch self {
        case .soundMode, .soundGenre, .source, .quickSelect: return true
        default: return false
        }
    }
}

// MARK: - Discovery

/// Denon and Marantz receivers announce their network player.
@MainActor final class ReceiverFinder: ObservableObject {
    struct Found: Identifiable, Equatable {
        let id: String
        let endpoint: NWEndpoint
    }

    @Published private(set) var found: [Found] = []
    private var browser: NWBrowser?

    /// The app is back on the screen. iOS ends the search of an app that was away.
    func resume() { if browser != nil { start() } }

    func start() {
        browser?.cancel()
        let browser = NWBrowser(for: .bonjour(type: "_heos-audio._tcp", domain: nil), using: .tcp)
        browser.browseResultsChangedHandler = { [weak self] results, _ in
            let list = results.compactMap { result -> Found? in
                guard case .service(let name, _, _, _) = result.endpoint else { return nil }
                return Found(id: name, endpoint: result.endpoint)
            }
            Task { @MainActor in self?.found = list.sorted { $0.id < $1.id } }
        }
        browser.start(queue: .main)
        self.browser = browser
    }

    func stop() {
        browser?.cancel()
        browser = nil
    }

    @Published private(set) var connecting = false

    func connect(_ found: Found) {
        connecting = true
        Task {
            defer { connecting = false }
            let hub = AvrHub.shared
            guard let address = await Self.address(of: found.endpoint) else {
                hub.notice("\(found.id)のアドレスがわかりません。「機器」でIPアドレスを入力してください。")
                return
            }
            hub.host = address
            hub.start()
        }
    }

    /// The receiver's IPv4 address, from a connection that is closed as soon as it is known.
    private static func address(of endpoint: NWEndpoint) async -> String? {
        let parameters = NWParameters.tcp
        (parameters.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options)?.version = .v4
        let connection = NWConnection(to: endpoint, using: parameters)
        defer { connection.cancel() }
        connection.start(queue: .global())
        for _ in 0..<40 {
            try? await Task.sleep(for: .milliseconds(100))
            if case .hostPort(.ipv4(let address), _) = connection.currentPath?.remoteEndpoint {
                return address.rawValue.map(String.init).joined(separator: ".")
            }
        }
        return nil
    }
}
