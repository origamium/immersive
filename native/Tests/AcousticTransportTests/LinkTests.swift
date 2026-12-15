import Network
import XCTest
@testable import AcousticTransport

final class LinkTests: XCTestCase {
    func testPairingURIRoundTrip() throws {
        let pairing = LinkPairing.generate(name: "居間の Apple TV", kind: .tv)
        XCTAssertEqual(LinkPairing(uri: pairing.uri), pairing)
        XCTAssertNil(LinkPairing(uri: pairing.uri.replacingOccurrences(of: "v=1", with: "v=2")))
        XCTAssertNil(LinkPairing(uri: "https://example.com/pair"))
        XCTAssertNil(LinkPairing(uri: "immersivelab://pair?v=1&id=x&k=tv&n=a&s=AAAA"))
    }

    func testRequestOverPreSharedKeyTLS() async throws {
        let pairing = LinkPairing.generate(name: "test", kind: .tv)
        let server = LinkServer(pairing: pairing, advertise: false) { op, body in
            if op == "fail" { throw TransportError.message("refused") }
            return ["op": op, "echo": body["value"] ?? NSNull()]
        }
        try server.start()
        defer { server.stop() }
        var port: UInt16?
        for _ in 0..<50 where port == nil || port == 0 {
            try await Task.sleep(for: .milliseconds(20))
            port = server.port
        }
        let endpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: try XCTUnwrap(port))!)

        let client = LinkClient(endpoint: endpoint, secret: pairing.secret)
        try await client.connect()
        let reply = try await client.request("hello", ["value": 42])
        XCTAssertEqual(reply["op"] as? String, "hello")
        XCTAssertEqual(reply["echo"] as? Int, 42)
        do {
            _ = try await client.request("fail")
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error.localizedDescription, "refused")
        }

        // Over loopback this does not reproduce session resumption; the Bonjour case is covered by the simulator check (implementation-plan §9).
        let stranger = LinkClient(endpoint: endpoint, secret: LinkPairing.generate(name: "x", kind: .tv).secret)
        do {
            try await stranger.connect(timeout: 3)
            _ = try await stranger.request("hello", timeout: 2)
            XCTFail("a different key must not reach the handler")
        } catch {}
        client.close()
    }

    func testLease() {
        let lease = LinkLease()
        XCTAssertTrue(lease.expired)
        lease.renew(seconds: 5)
        XCTAssertFalse(lease.expired)
        lease.clear()
        XCTAssertTrue(lease.expired)
    }
}
