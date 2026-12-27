import Foundation
import Network

/// The receiver's control port as a stream of lines. It reports every change by itself, whoever made it.
public protocol DenonLines: AnyObject, Sendable {
    func open(onLine: @escaping @Sendable (String) -> Void, onClose: @escaping @Sendable () -> Void) async throws
    /// Read-only questions; the answers arrive as lines.
    func ask(_ queries: [String]) async
    func send(_ command: DenonCommand) async throws
    func close()
}

/// Port 23 takes one client at a time, so keep a session open only while a screen needs it.
public final class DenonSession: DenonLines, @unchecked Sendable {
    private let connection: NWConnection
    /// Everything below is touched on this queue only.
    private let queue = DispatchQueue(label: "denon.session")
    private var opening: CheckedContinuation<Void, Error>?
    private var onLine: (@Sendable (String) -> Void)?
    private var onClose: (@Sendable () -> Void)?
    private var buffer = ""
    private var closed = false
    /// When the next line may be sent.
    private var free = ContinuousClock.now

    public init(host: String) throws {
        _ = try DenonHTTPTransport(host: host)
        connection = NWConnection(host: NWEndpoint.Host(host), port: 23, using: .tcp)
    }

    public func open(onLine: @escaping @Sendable (String) -> Void, onClose: @escaping @Sendable () -> Void) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            queue.async { [self] in
                opening = continuation
                self.onLine = onLine
                self.onClose = onClose
                connection.stateUpdateHandler = { [weak self] state in self?.changed(state) }
                connection.start(queue: queue)
                queue.asyncAfter(deadline: .now() + 4) { [weak self] in
                    if self?.opening != nil { self?.end(DenonError.transport("AVアンプの設定用の接続がタイムアウトしました")) }
                }
            }
        }
    }

    public func ask(_ queries: [String]) async {
        for query in queries where query.hasSuffix("?") && !query.contains("\r") {
            await turn()
            if Task.isCancelled { return }
            transmit(query)
        }
    }

    public func send(_ command: DenonCommand) async throws {
        let line = try command.wire()
        await turn()
        transmit(line)
    }

    /// The protocol asks for 50 ms between commands, whoever sends them.
    private func turn() async {
        let wait = queue.sync {
            let turn = max(free, .now)
            free = turn + .milliseconds(50)
            return turn - .now
        }
        try? await Task.sleep(for: wait)
    }

    private func transmit(_ line: String) { connection.send(content: Data((line + "\r").utf8), completion: .idempotent) }

    public func close() {
        queue.async { [self] in
            onClose = nil
            end(CancellationError())
        }
    }

    private func changed(_ state: NWConnection.State) {
        switch state {
        case .ready:
            opening?.resume()
            opening = nil
            receive()
        // Refused while another app holds the port; NWConnection would keep retrying.
        case .waiting(let error), .failed(let error):
            end(DenonError.transport("AVアンプの設定用の接続を開けません。ほかのアプリがつながっている間は使えません（\(error.localizedDescription)）"))
        default: break
        }
    }

    private func end(_ error: Error) {
        guard !closed else { return }
        closed = true
        connection.cancel()
        if let opening {
            self.opening = nil
            opening.resume(throwing: error)
        } else {
            onClose?()
        }
        onLine = nil
        onClose = nil
    }

    private func receive() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] data, _, complete, error in
            guard let self, !closed else { return }
            if let data {
                buffer += String(decoding: data, as: UTF8.self)
                var lines = buffer.components(separatedBy: "\r")
                buffer = lines.removeLast()
                if buffer.count > 4096 { buffer = "" }
                for line in lines where !line.isEmpty { onLine?(line) }
            }
            if complete || error != nil { end(error ?? CancellationError()) } else { receive() }
        }
    }
}
