import XCTest
import Darwin
@testable import DLNACore

final class DiscoveryTests: XCTestCase {
    func testLoopbackSSDPRequestAndDuplicateResponses() throws {
        let fd = Darwin.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        XCTAssertGreaterThanOrEqual(fd, 0)
        guard fd >= 0 else { return }
        defer { Darwin.close(fd) }
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        XCTAssertEqual(bound, 0)
        guard bound == 0 else { return }
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &length) }
        }
        var timeout = timeval(tv_sec: 2, tv_usec: 0)
        _ = setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        let expectation = expectation(description: "Valid SSDP M-SEARCH received")
        DispatchQueue.global().async {
            var buffer = [UInt8](repeating: 0, count: 4096)
            var peer = sockaddr_in()
            var peerLength = socklen_t(MemoryLayout<sockaddr_in>.size)
            let count = withUnsafeMutablePointer(to: &peer) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.recvfrom(fd, &buffer, buffer.count, 0, $0, &peerLength) }
            }
            guard count > 0 else { expectation.fulfill(); return XCTFail("No SSDP request received") }
            let request = String(decoding: buffer.prefix(count), as: UTF8.self)
            XCTAssertTrue(request.hasPrefix("M-SEARCH * HTTP/1.1\r\n"))
            XCTAssertTrue(request.contains("MAN: \"ssdp:discover\""))
            XCTAssertTrue(request.contains("ST: urn:schemas-upnp-org:"))
            let response = "HTTP/1.1 200 OK\r\nLOCATION: http://127.0.0.1:8200/rootDesc.xml\r\n\r\n"
            for _ in 0..<2 {
                _ = response.withCString { bytes in
                    withUnsafePointer(to: &peer) {
                        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.sendto(fd, bytes, strlen(bytes), 0, $0, peerLength) }
                    }
                }
            }
            expectation.fulfill()
        }
        let locations = try SSDPDiscovery.locations(seconds: 0.3, destination: "127.0.0.1", port: UInt16(bigEndian: address.sin_port), interfaces: ["127.0.0.1"])
        wait(for: [expectation], timeout: 3)
        XCTAssertEqual(locations.map(\.absoluteString), ["http://127.0.0.1:8200/rootDesc.xml"])
    }
}
