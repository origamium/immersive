import AcousticTransport
import DenonControl
import Network
import SwiftUI

/// The receiver is controlled from the iPhone directly. Same service and paths as the Mac loopback API.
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
    private(set) var service: ReceiverService?
    private var openLines: (() throws -> any DenonLines)?
    private var poll: Task<Void, Never>?
    private var nudging: Task<Void, Never>?

    private var receiverID: String {
        if let id = UserDefaults.standard.string(forKey: "avrReceiverID") { return id }
        let id = UUID().uuidString.lowercased()
        UserDefaults.standard.set(id, forKey: "avrReceiverID")
        return id
    }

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

    private func connect(lines: @escaping () throws -> any DenonLines, _ open: @escaping () async throws -> any DenonHTTP) {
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
                service = ReceiverService(controller: controller, receiverID: receiverID)
                openLines = lines
                running = true
                reachable = true
                status = ""
                poll = Task { await watch(controller) }
                if watching { openSession() }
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
        closeSession()
        if let controller = service?.controller { Task { await controller.shutdown() } }
        service = nil
        openLines = nil
        state = nil
        report = ReceiverReport()
        running = false
        reachable = false
        UserDefaults.standard.set(false, forKey: "avrRunning")
        status = ""
    }

    func request(method: String, path: String, body: Any?) async throws -> Any {
        guard let service else { throw TransportError.message("iPhoneアプリの「機器」でAVRに接続してください") }
        // The receiver list involves no AVR traffic; the Web screen reads it once.
        guard reachable || path == "/api/receivers" else { throw TransportError.message("AVRと通信できません。電源とネットワークを確認してください") }
        let data = try body.map { try JSONSerialization.data(withJSONObject: $0) } ?? Data()
        return try await service.route(method: method, uri: path, data: data)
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
        guard !Task.isCancelled, service?.controller === controller else { return }
        if active != measuring { measuring = active }
        let answers = DenonClient.liveMethods.contains { next.errors[$0] == nil }
        if answers != reachable {
            reachable = answers
            status = answers ? "" : "AVRと通信できません。応答があるまで再試行します"
        }
        // Another input or mode brings another list of modes.
        let stale = !all && (next.zones["zone1"]?.source != state?.zones["zone1"]?.source || next.surround != state?.surround)
        if next.revision != state?.revision { state = next }
        if stale { await read(controller, all: true) }
    }

    /// Reads again right away, once, however many changes arrive together.
    private func nudge(all: Bool = false) {
        guard let controller = service?.controller else { return }
        nudging?.cancel()
        nudging = Task {
            try? await Task.sleep(for: .milliseconds(150))
            guard !Task.isCancelled else { return }
            await read(controller, all: all)
        }
    }

    // MARK: Operations

    func send(_ command: DenonCommand) {
        guard let controller = service?.controller else { return }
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

    @Published private var wantedVolumes: [Int: Double] = [:]
    private var sendingVolumes: Set<Int> = []

    func volume(_ zone: Int) -> Double? { wantedVolumes[zone] ?? state?.zones["zone\(zone)"]?.volume }

    /// Follows a slider: at most one command is on its way, and the last value always arrives.
    func setVolume(_ value: Double, zone: Int = 1) {
        guard let controller = service?.controller, value != volume(zone) else { return }
        wantedVolumes[zone] = value
        guard sendingVolumes.insert(zone).inserted else { return }
        Task {
            defer { sendingVolumes.remove(zone) }
            while let wanted = wantedVolumes[zone] {
                do { try await controller.control(.volume(zone, wanted)) } catch {
                    failure = error.localizedDescription
                    wantedVolumes[zone] = nil
                    break
                }
                try? await Task.sleep(for: .milliseconds(120))
                guard wantedVolumes[zone] == wanted else { continue }
                await read(controller, all: false)
                if wantedVolumes[zone] == wanted { wantedVolumes[zone] = nil }
            }
        }
    }

    // MARK: Control port

    enum Session: Equatable { case closed, opening, open, failed(String) }
    @Published private(set) var session = Session.closed
    @Published private(set) var report = ReceiverReport()
    private var lines: (any DenonLines)?
    private var received: [String] = []

    /// The control port takes one client, so it is held only while the amplifier screen is on.
    var watching = false {
        didSet {
            guard watching != oldValue else { return }
            if watching { openSession(); nudge() } else { closeSession() }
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
                    await lines.ask(ReceiverReport.queries + ReceiverSpeakerSetup.queries)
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
        lines?.close()
        lines = nil
        session = .closed
    }

    private func dropped(_ closed: any DenonLines) {
        guard lines === closed else { return }
        lines = nil
        session = .opening
        Task {
            try? await Task.sleep(for: .seconds(3))
            if watching { openSession() }
        }
    }

    private func receive(_ line: String, from source: any DenonLines) {
        guard lines === source else { return }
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

    private var asked: [String: String] = [:]

    /// Shows the value at once and corrects it if the receiver reports another.
    func set(_ setting: ReceiverSetting, _ token: String) {
        guard let controller = service?.controller, let lines, let line = setting.wire(token) else { return }
        let before = report[setting].map { setting.key + $0 }
        report.apply(line)
        asked[setting.id] = token
        Task {
            do { try await controller.control(.setting(line), over: lines) } catch {
                if let before { report.apply(before) }
                failure = error.localizedDescription
                return
            }
            try? await Task.sleep(for: .milliseconds(500))
            guard asked[setting.id] == token else { return }
            await lines.ask([setting.query])
            try? await Task.sleep(for: .milliseconds(700))
            guard asked[setting.id] == token else { return }
            asked[setting.id] = nil
            if session == .open, report[setting] != token {
                failure = "「\(setting.title)」は、いまの入力やサウンドモードでは変更できません。"
            }
        }
    }

    // MARK: Speaker setup

    struct SpeakerBackup: Codable, Equatable {
        var date: Date
        var setup: ReceiverSpeakerSetup
    }

    /// The setup as it was before the first change made here.
    @Published private(set) var speakerBackup = UserDefaults.standard.data(forKey: "avrSpeakerBackup").flatMap { try? JSONDecoder().decode(SpeakerBackup.self, from: $0) } {
        didSet { UserDefaults.standard.set(try? JSONEncoder().encode(speakerBackup), forKey: "avrSpeakerBackup") }
    }
    @Published private(set) var writingSpeakers = false

    func change(_ changes: [ReceiverSpeakerSetup.Change]) {
        guard let controller = service?.controller, let lines, !writingSpeakers, !changes.isEmpty else { return }
        if speakerBackup == nil { speakerBackup = SpeakerBackup(date: Date(), setup: report.speakers) }
        writingSpeakers = true
        Task {
            defer { writingSpeakers = false }
            do {
                var target = report.speakers
                for change in changes {
                    _ = target.apply(try change.wire())
                    try await controller.control(.speakers(change), over: lines)
                    try await Task.sleep(for: .milliseconds(120))
                }
                try await Task.sleep(for: .milliseconds(400))
                await lines.ask(Array(Set(changes.map(\.query))))
                try await Task.sleep(for: .milliseconds(1500))
                if !report.speakers.changes(to: target).isEmpty { failure = "一部のスピーカー設定をAVアンプが受け付けませんでした。" }
            } catch {
                failure = error.localizedDescription
            }
            if let backup = speakerBackup, report.speakers.changes(to: backup.setup).isEmpty { speakerBackup = nil }
        }
    }

    func restoreSpeakers() {
        if let speakerBackup { change(report.speakers.changes(to: speakerBackup.setup)) }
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

    func start() {
        guard browser == nil else { return }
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
                hub.failure = "\(found.id)のアドレスがわかりません。「機器」でIPアドレスを入力してください。"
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
