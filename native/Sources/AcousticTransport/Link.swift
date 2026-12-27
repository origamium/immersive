import CryptoKit
import Foundation
import Network
import Security

/// Local network link between the iPhone (controller) and Apple TV endpoints.
/// Discovery is Bonjour; every connection is TLS with a pre-shared key that the iPhone reads from a QR code on the endpoint.
public enum Link {
    public static let service = "_immersivelab._tcp"
    static let maximumFrame = 8 * 1024 * 1024

    static func parameters(secret: Data) -> NWParameters {
        let tls = NWProtocolTLS.Options()
        let code = HMAC<SHA256>.authenticationCode(for: Data("immersivelab-link-v1".utf8), using: SymmetricKey(data: secret))
        let key = Data(code).withUnsafeBytes { DispatchData(bytes: $0) }
        let identity = Data("immersivelab".utf8).withUnsafeBytes { DispatchData(bytes: $0) }
        sec_protocol_options_add_pre_shared_key(tls.securityProtocolOptions, key as __DispatchData, identity as __DispatchData)
        sec_protocol_options_append_tls_ciphersuite(tls.securityProtocolOptions,
                                                    tls_ciphersuite_t(rawValue: UInt16(TLS_PSK_WITH_AES_128_GCM_SHA256))!)
        // Every connection must prove the current key. A resumed session would skip that, even after the TV re-keys.
        sec_protocol_options_set_tls_resumption_enabled(tls.securityProtocolOptions, false)
        sec_protocol_options_set_tls_tickets_enabled(tls.securityProtocolOptions, false)
        let tcp = NWProtocolTCP.Options()
        tcp.enableKeepalive = true
        tcp.keepaliveIdle = 2
        tcp.noDelay = true
        let parameters = NWParameters(tls: tls, tcp: tcp)
        parameters.includePeerToPeer = true
        return parameters
    }
}

public enum LinkKind: String, Codable, Sendable {
    case tv
}

/// What an endpoint shows as a QR code. The secret never travels over the network.
public struct LinkPairing: Codable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let kind: LinkKind
    public let secret: Data

    public init(id: String, name: String, kind: LinkKind, secret: Data) {
        self.id = id
        self.name = name
        self.kind = kind
        self.secret = secret
    }

    public static func generate(name: String, kind: LinkKind, id: String = UUID().uuidString.lowercased()) -> LinkPairing {
        var bytes = [UInt8](repeating: 0, count: 32)
        precondition(SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess)
        return LinkPairing(id: id, name: name, kind: kind, secret: Data(bytes))
    }

    public var uri: String {
        var c = URLComponents()
        c.scheme = "immersivelab"
        c.host = "pair"
        c.queryItems = [URLQueryItem(name: "v", value: "1"), URLQueryItem(name: "id", value: id),
                        URLQueryItem(name: "k", value: kind.rawValue), URLQueryItem(name: "n", value: name),
                        URLQueryItem(name: "s", value: secret.base64EncodedString().replacingOccurrences(of: "+", with: "-")
                            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: ""))]
        return c.string!
    }

    public init?(uri: String) {
        guard let c = URLComponents(string: uri), c.scheme == "immersivelab", c.host == "pair" else { return nil }
        func item(_ name: String) -> String? { c.queryItems?.first { $0.name == name }?.value }
        guard item("v") == "1", let id = item("id"), UUID(uuidString: id) != nil, let kind = item("k").flatMap(LinkKind.init),
              let name = item("n"), !name.isEmpty, name.count <= 120, var s = item("s") else { return nil }
        s = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while s.count % 4 != 0 { s += "=" }
        guard let secret = Data(base64Encoded: s), secret.count == 32 else { return nil }
        self.init(id: id.lowercased(), name: name, kind: kind, secret: secret)
    }
}

/// The endpoint's own identity, kept in its Keychain.
public enum LinkIdentity {
    static let account = "link-endpoint"

    public static func load(name: String, kind: LinkKind) throws -> LinkPairing {
        if let data = Keychain.read(account), let stored = try? JSONDecoder().decode(LinkPairing.self, from: data), stored.kind == kind {
            return LinkPairing(id: stored.id, name: name, kind: kind, secret: stored.secret)
        }
        return try reset(name: name, kind: kind)
    }

    /// A new secret: every paired iPhone has to pair again.
    public static func reset(name: String, kind: LinkKind) throws -> LinkPairing {
        let pairing = LinkPairing.generate(name: name, kind: kind)
        try Keychain.write(JSONEncoder().encode(pairing), account: account)
        return pairing
    }
}

/// Endpoints this controller has paired with. Secrets live in the Keychain, the list in UserDefaults.
public enum LinkPeers {
    static let key = "linkPeers"

    public static func all() -> [LinkPairing] {
        let ids = UserDefaults.standard.stringArray(forKey: key) ?? []
        return ids.compactMap { id in Keychain.read("link-peer:\(id)").flatMap { try? JSONDecoder().decode(LinkPairing.self, from: $0) } }
    }

    public static func save(_ pairing: LinkPairing) throws {
        try Keychain.write(JSONEncoder().encode(pairing), account: "link-peer:\(pairing.id)")
        var ids = UserDefaults.standard.stringArray(forKey: key) ?? []
        if !ids.contains(pairing.id) { ids.append(pairing.id) }
        UserDefaults.standard.set(ids, forKey: key)
    }

    public static func remove(_ id: String) {
        Keychain.delete("link-peer:\(id)")
        UserDefaults.standard.set((UserDefaults.standard.stringArray(forKey: key) ?? []).filter { $0 != id }, forKey: key)
    }
}

/// Length-prefixed JSON frames over one connection.
final class LinkChannel: @unchecked Sendable {
    let connection: NWConnection
    private let queue: DispatchQueue
    var onMessage: (([String: Any]) -> Void)?
    var onState: ((NWConnection.State) -> Void)?
    private var closed = false

    init(_ connection: NWConnection, queue: DispatchQueue) {
        self.connection = connection
        self.queue = queue
    }

    func start() {
        connection.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            self.onState?(state)
            if case .ready = state { self.receiveHeader() }
        }
        connection.start(queue: queue)
    }

    func send(_ object: [String: Any]) {
        guard let body = try? jsonData(object), body.count <= Link.maximumFrame else { return }
        var length = UInt32(body.count).bigEndian
        var frame = Data(bytes: &length, count: 4)
        frame.append(body)
        connection.send(content: frame, completion: .contentProcessed { [weak self] error in
            if error != nil { self?.close() }
        })
    }

    func close() {
        guard !closed else { return }
        closed = true
        connection.cancel()
    }

    private func receiveHeader() {
        connection.receive(minimumIncompleteLength: 4, maximumLength: 4) { [weak self] data, _, complete, error in
            guard let self else { return }
            guard error == nil, let data, data.count == 4 else { if complete || error != nil { self.close() }; return }
            let length = Int(data.reduce(UInt32(0)) { $0 << 8 | UInt32($1) })
            guard length > 0, length <= Link.maximumFrame else { self.close(); return }
            self.receiveBody(length)
        }
    }

    private func receiveBody(_ length: Int) {
        connection.receive(minimumIncompleteLength: length, maximumLength: length) { [weak self] data, _, complete, error in
            guard let self else { return }
            guard error == nil, let data, data.count == length,
                  let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { self.close(); return }
            self.onMessage?(object)
            if complete { self.close() } else { self.receiveHeader() }
        }
    }
}

/// Endpoint side. Requests are `{id, op, body}`; replies are `{id, ok, result}` or `{id, ok: false, error}`.
public final class LinkServer: @unchecked Sendable {
    public typealias Handler = @Sendable (_ op: String, _ body: [String: Any]) async throws -> [String: Any]

    public let pairing: LinkPairing
    private let advertise: Bool
    private let handler: Handler
    private let queue = DispatchQueue(label: "link.server")
    private var listener: NWListener?
    private var channels: [ObjectIdentifier: LinkChannel] = [:]
    /// Number of authenticated controllers. Called on the link queue.
    public var onConnections: (@Sendable (Int) -> Void)?
    public var onFailure: (@Sendable (String) -> Void)?

    public init(pairing: LinkPairing, advertise: Bool = true, handler: @escaping Handler) {
        self.pairing = pairing
        self.advertise = advertise
        self.handler = handler
    }

    public func start() throws { try queue.sync { try listen() } }

    private func listen() throws {
        listener?.cancel()
        let listener = try NWListener(using: Link.parameters(secret: pairing.secret))
        if advertise {
            listener.service = NWListener.Service(name: pairing.name, type: Link.service,
                                                  txtRecord: NWTXTRecord(["id": pairing.id, "kind": pairing.kind.rawValue]))
        }
        listener.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
        listener.stateUpdateHandler = { [weak self, weak listener] state in
            guard let self else { return }
            switch state {
            case .ready:
                onConnections?(channels.count)
            case let .failed(error):
                onFailure?(error.localizedDescription)
                // The network can go away for a while.
                queue.asyncAfter(deadline: .now() + 3) { if let listener, self.listener === listener { try? self.listen() } }
            default:
                break
            }
        }
        listener.start(queue: queue)
        self.listener = listener
    }

    public func stop() {
        queue.sync {
            listener?.cancel()
            listener = nil
            channels.values.forEach { $0.close() }
            channels = [:]
        }
    }

    /// Bound port once listening; used by tests that connect without Bonjour.
    public var port: UInt16? { queue.sync { listener?.port?.rawValue } }

    private func accept(_ connection: NWConnection) {
        let channel = LinkChannel(connection, queue: queue)
        let key = ObjectIdentifier(channel)
        channel.onState = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                self.channels[key] = channel
                self.onConnections?(self.channels.count)
            case .failed, .cancelled:
                if self.channels.removeValue(forKey: key) != nil { self.onConnections?(self.channels.count) }
            default:
                break
            }
        }
        channel.onMessage = { [weak self, weak channel] message in
            guard let self, let id = message["id"] as? Int, let op = message["op"] as? String else { return }
            let body = dictionary(message["body"]), handler = self.handler
            Task {
                var reply: [String: Any] = ["id": id]
                do {
                    reply["ok"] = true
                    reply["result"] = try await handler(op, body)
                } catch {
                    reply["ok"] = false
                    reply["error"] = error.localizedDescription
                }
                channel?.send(reply)
            }
        }
        channel.start()
    }
}

/// Controller side: one connection to one endpoint.
public final class LinkClient: @unchecked Sendable {
    private let channel: LinkChannel
    private let queue: DispatchQueue
    private var pending: [Int: CheckedContinuation<[String: Any], Error>] = [:]
    private var next = 1
    private var ready: CheckedContinuation<Void, Error>?
    private(set) public var isOpen = false
    public var onClose: (@Sendable () -> Void)?

    public init(endpoint: NWEndpoint, secret: Data) {
        let queue = DispatchQueue(label: "link.client")
        self.queue = queue
        channel = LinkChannel(NWConnection(to: endpoint, using: Link.parameters(secret: secret)), queue: queue)
        channel.onMessage = { [weak self] message in self?.receive(message) }
        channel.onState = { [weak self] state in self?.state(state) }
    }

    public func connect(timeout: Double = 8) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            queue.async {
                self.ready = continuation
                self.channel.start()
                self.queue.asyncAfter(deadline: .now() + timeout) {
                    self.ready?.resume(throwing: TransportError.message("接続がタイムアウトしました。同じネットワークか、ペアリングを確認してください。"))
                    self.ready = nil
                    if !self.isOpen { self.channel.close() }
                }
            }
        }
    }

    public func request(_ op: String, _ body: [String: Any] = [:], timeout: Double = 20) async throws -> [String: Any] {
        try await withCheckedThrowingContinuation { continuation in
            queue.async {
                guard self.isOpen else {
                    continuation.resume(throwing: TransportError.message("接続されていません"))
                    return
                }
                let id = self.next
                self.next += 1
                self.pending[id] = continuation
                self.channel.send(["id": id, "op": op, "body": body])
                self.queue.asyncAfter(deadline: .now() + timeout) {
                    self.pending.removeValue(forKey: id)?.resume(throwing: TransportError.message("\(op) の応答がありません"))
                }
            }
        }
    }

    public func close() { queue.async { self.channel.close() } }

    private func state(_ state: NWConnection.State) {
        switch state {
        case .ready:
            isOpen = true
            ready?.resume()
            ready = nil
        case let .waiting(error), let .failed(error):
            fail(TransportError.message("接続できません（\(error.localizedDescription)）。ペアリングをやり直すと直ることがあります。"))
        case .cancelled:
            fail(TransportError.message("接続が切れました"))
        default:
            break
        }
    }

    private func fail(_ error: Error) {
        let wasOpen = isOpen
        isOpen = false
        ready?.resume(throwing: error)
        ready = nil
        pending.values.forEach { $0.resume(throwing: error) }
        pending = [:]
        channel.close()
        if wasOpen { onClose?() }
    }

    private func receive(_ message: [String: Any]) {
        guard let id = message["id"] as? Int, let continuation = pending.removeValue(forKey: id) else { return }
        if message["ok"] as? Bool == true {
            continuation.resume(returning: dictionary(message["result"]))
        } else {
            continuation.resume(throwing: TransportError.message(message["error"] as? String ?? "失敗しました"))
        }
    }
}

/// Bonjour discovery of endpoints.
public final class LinkBrowser: @unchecked Sendable {
    public struct Found: Equatable, Sendable {
        public let id: String
        public let name: String
        public let kind: LinkKind
        public let endpoint: NWEndpoint
    }

    private var browser: NWBrowser?
    private let queue = DispatchQueue(label: "link.browser")
    public var onChange: (@Sendable ([Found]) -> Void)?

    public init() {}

    /// Starts anew if it has been started before.
    public func start() { queue.sync { browse() } }

    private func browse() {
        browser?.cancel()
        let parameters = NWParameters()
        parameters.includePeerToPeer = true
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: Link.service, domain: nil), using: parameters)
        browser.browseResultsChangedHandler = { [weak self] results, _ in self?.report(results) }
        browser.stateUpdateHandler = { [weak self, weak browser] state in
            guard let self else { return }
            switch state {
            case .ready:
                // A search that finds nothing never calls the handler above. What the last search found would stay.
                queue.asyncAfter(deadline: .now() + 2) { if let browser, self.browser === browser { self.report(browser.browseResults) } }
            case .failed:
                queue.asyncAfter(deadline: .now() + 1) { if let browser, self.browser === browser { self.browse() } }
            default:
                break
            }
        }
        browser.start(queue: queue)
        self.browser = browser
    }

    private func report(_ results: Set<NWBrowser.Result>) {
        onChange?(results.compactMap { result in
            guard case let .bonjour(txt) = result.metadata, let id = txt["id"], let kind = txt["kind"].flatMap(LinkKind.init),
                  case let .service(name, _, _, _) = result.endpoint else { return nil }
            return Found(id: id.lowercased(), name: name, kind: kind, endpoint: result.endpoint)
        })
    }

    public func stop() {
        queue.sync {
            browser?.cancel()
            browser = nil
        }
    }
}

/// Lease kept by an endpoint while something is playing or shown: stops when not renewed in time.
public final class LinkLease: @unchecked Sendable {
    private let lock = NSLock()
    private var deadline = Date.distantPast

    public init() {}

    public func renew(seconds: Double = 5) {
        lock.lock(); deadline = Date().addingTimeInterval(seconds); lock.unlock()
    }

    public func clear() {
        lock.lock(); deadline = .distantPast; lock.unlock()
    }

    public var expired: Bool {
        lock.lock(); defer { lock.unlock() }
        return Date() > deadline
    }
}
