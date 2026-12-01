import Foundation
import Darwin

public struct DiscoveryResult: Codable {
    public let servers: [MediaServer]
    public let warnings: [String]
    public let warningDetails: [HelperIssue]
}

public enum SSDPDiscovery {
    public static func location(in packet: String) -> URL? {
        let lines = packet.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard let first = lines.first, first.uppercased().hasPrefix("HTTP/1.1 200") else { return nil }
        for line in lines.dropFirst() {
            let parts = line.split(separator: ":", maxSplits: 1).map(String.init)
            if parts.count == 2, parts[0].lowercased() == "location" {
                return try? httpURL(parts[1].trimmingCharacters(in: .whitespacesAndNewlines))
            }
        }
        return nil
    }

    private static func interfaceAddresses() -> [String] {
        var pointer: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&pointer) == 0 else { return [] }
        defer { freeifaddrs(pointer) }
        var result: Set<String> = []
        var current = pointer
        while let item = current {
            defer { current = item.pointee.ifa_next }
            let flags = Int32(item.pointee.ifa_flags)
            guard flags & IFF_UP != 0, flags & IFF_MULTICAST != 0, flags & IFF_LOOPBACK == 0,
                  let address = item.pointee.ifa_addr, address.pointee.sa_family == UInt8(AF_INET) else { continue }
            var buffer = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            var ipv4 = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr }
            if inet_ntop(AF_INET, &ipv4, &buffer, socklen_t(INET_ADDRSTRLEN)) != nil {
                result.insert(String(cString: buffer))
            }
        }
        return result.sorted()
    }

    // Destination/interface parameters also support deterministic loopback protocol tests.
    public static func locations(seconds: Double = 2, destination: String = "239.255.255.250", port: UInt16 = 1900, interfaces: [String]? = nil, searchTargets: [String]? = nil) throws -> [URL] {
        guard seconds.isFinite, (0.1...10).contains(seconds) else { throw DLNAError("Discovery wait must be between 0.1 and 10 seconds.") }
        let targets = searchTargets ?? ["urn:schemas-upnp-org:device:MediaServer:1", "urn:schemas-upnp-org:service:ContentDirectory:1"]
        guard !targets.isEmpty, targets.count <= 16, targets.allSatisfy({ !$0.isEmpty && $0.utf8.count <= 256 && !$0.contains(where: { $0.isWhitespace || $0.isNewline }) }) else { throw DLNAError("Invalid SSDP search targets.") }
        var target = sockaddr_in()
        target.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        target.sin_family = sa_family_t(AF_INET)
        target.sin_port = port.bigEndian
        guard inet_pton(AF_INET, destination, &target.sin_addr) == 1 else { throw DLNAError("Invalid SSDP destination address.") }
        let addresses = interfaces ?? interfaceAddresses()
        var sockets: [Int32] = []
        defer { for fd in sockets { Darwin.close(fd) } }
        for address in addresses.isEmpty ? ["0.0.0.0"] : addresses {
            let fd = Darwin.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
            guard fd >= 0 else { continue }
            var local = sockaddr_in()
            local.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            local.sin_family = sa_family_t(AF_INET)
            guard inet_pton(AF_INET, address, &local.sin_addr) == 1 else { Darwin.close(fd); continue }
            let bound = withUnsafePointer(to: &local) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
            }
            guard bound == 0 else { Darwin.close(fd); continue }
            var outgoing = local.sin_addr
            var ttl: UInt8 = 2
            _ = setsockopt(fd, IPPROTO_IP, IP_MULTICAST_IF, &outgoing, socklen_t(MemoryLayout<in_addr>.size))
            _ = setsockopt(fd, IPPROTO_IP, IP_MULTICAST_TTL, &ttl, socklen_t(MemoryLayout<UInt8>.size))
            sockets.append(fd)
        }
        guard !sockets.isEmpty else { throw DLNAError("Unable to create an SSDP socket. Check Local Network permission.") }
        var sends = 0
        for fd in sockets {
            for searchTarget in targets {
                let request = "M-SEARCH * HTTP/1.1\r\nHOST: \(destination):\(port)\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\nST: \(searchTarget)\r\n\r\n"
                let sent = request.withCString { bytes in
                    withUnsafePointer(to: &target) {
                        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                            Darwin.sendto(fd, bytes, strlen(bytes), 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                        }
                    }
                }
                if sent > 0 { sends += 1 }
            }
        }
        guard sends > 0 else { throw DLNAError("Unable to send SSDP discovery requests. Check your local network connection.") }
        let deadline = ProcessInfo.processInfo.systemUptime + seconds
        var seen: Set<String> = []
        var packets = 0
        while ProcessInfo.processInfo.systemUptime < deadline && packets < 2048 && seen.count < 32 {
            var descriptors = sockets.map { pollfd(fd: $0, events: Int16(POLLIN), revents: 0) }
            let remaining = max(1, Int32((deadline - ProcessInfo.processInfo.systemUptime) * 1000))
            let ready = Darwin.poll(&descriptors, nfds_t(descriptors.count), min(remaining, 200))
            if ready < 0 {
                if errno == EINTR { continue }
                throw DLNAError("Unable to receive SSDP responses.")
            }
            if ready == 0 { continue }
            for descriptor in descriptors where descriptor.revents & Int16(POLLIN) != 0 {
                var buffer = [UInt8](repeating: 0, count: 16384)
                let size = Darwin.recv(descriptor.fd, &buffer, buffer.count, 0)
                packets += 1
                if size > 0, let url = location(in: String(decoding: buffer.prefix(Int(size)), as: UTF8.self)) {
                    seen.insert(url.absoluteString)
                }
            }
        }
        return seen.sorted().compactMap(URL.init(string:))
    }

    public static func discover(seconds: Double = 2) throws -> DiscoveryResult {
        let urls = try locations(seconds: seconds)
        let result = DiscoveryProbe.collect(urls) { url, timeout in try DLNAClient.describe(url, timeout: timeout) }
        var seen = Set<String>()
        let servers = result.values.filter { seen.insert($0.id).inserted }
        let issues = result.issues.sorted { ($0.host ?? "") < ($1.host ?? "") }
        return DiscoveryResult(servers: servers.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending },
                               warnings: issues.map { "\($0.host ?? "Device"): \($0.error)" }, warningDetails: issues)
    }
}
