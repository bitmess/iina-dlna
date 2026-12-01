import Foundation
import Darwin

final class SSDPAdvertiser {
    struct Interface { let fd: Int32; let address: String }
    private var interfaces: [Interface] = []
    private let targets: [(String, String)]
    private let port: UInt16
    private let queue = DispatchQueue(label: "org.iina.dlna.ssdp")
    private var timer: DispatchSourceTimer?
    private var running = false
    init(router: ServiceRouter) {
        port = router.port
        let root = router.server ? router.serverID : router.rendererID
        var targets = [("upnp:rootdevice", "\(root)::upnp:rootdevice")]
        func add(_ udn: String, device: String, services: [String]) {
            targets.append((udn,udn)); let type = "urn:schemas-upnp-org:device:\(device):1"; targets.append((type,"\(udn)::\(type)"))
            for service in services { let type = "urn:schemas-upnp-org:service:\(service):1"; targets.append((type,"\(udn)::\(type)")) }
        }
        if router.server { add(router.serverID, device: "MediaServer", services: ["ContentDirectory","ConnectionManager"]) }
        if router.renderer { add(router.rendererID, device: "MediaRenderer", services: ["AVTransport","RenderingControl","ConnectionManager"]) }
        self.targets = targets
    }
    func start() {
        queue.sync {
            running = true
            for address in activeIPv4() {
                let fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP); guard fd >= 0 else { continue }
                var reuse: Int32 = 1
                setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout.size(ofValue: reuse)))
                setsockopt(fd, SOL_SOCKET, SO_REUSEPORT, &reuse, socklen_t(MemoryLayout.size(ofValue: reuse)))
                var bindAddress = sockaddr_in(); bindAddress.sin_len = UInt8(MemoryLayout<sockaddr_in>.size); bindAddress.sin_family = sa_family_t(AF_INET); bindAddress.sin_port = UInt16(1900).bigEndian; bindAddress.sin_addr.s_addr = INADDR_ANY
                let bound = withUnsafePointer(to: &bindAddress) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
                var membership = ip_mreq(); membership.imr_multiaddr.s_addr = inet_addr("239.255.255.250"); membership.imr_interface.s_addr = inet_addr(address)
                guard bound == 0, setsockopt(fd, IPPROTO_IP, IP_ADD_MEMBERSHIP, &membership, socklen_t(MemoryLayout.size(ofValue: membership))) == 0 else { close(fd); continue }
                var local = in_addr(s_addr: inet_addr(address)); var ttl: UInt8 = 2
                setsockopt(fd, IPPROTO_IP, IP_MULTICAST_IF, &local, socklen_t(MemoryLayout.size(ofValue: local)))
                setsockopt(fd, IPPROTO_IP, IP_MULTICAST_TTL, &ttl, socklen_t(MemoryLayout.size(ofValue: ttl)))
                _ = fcntl(fd, F_SETFL, O_NONBLOCK)
                interfaces.append(Interface(fd: fd, address: address))
            }
            notify("ssdp:alive")
            let timer = DispatchSource.makeTimerSource(queue: queue); self.timer = timer
            var ticks = 0
            timer.schedule(deadline: .now(), repeating: .milliseconds(100))
            timer.setEventHandler { [weak self] in guard let self = self else { return }; self.receive(); ticks += 1; if ticks >= 600 { ticks = 0; self.notify("ssdp:alive") } }; timer.resume()
        }
    }
    func stop() { queue.sync { running = false; timer?.cancel(); timer = nil; notify("ssdp:byebye"); for interface in interfaces { close(interface.fd) }; interfaces.removeAll() } }
    private func send(_ message: String, interface: Interface, destination: sockaddr_in) {
        var destination = destination
        message.withCString { pointer in withUnsafePointer(to: &destination) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { _ = sendto(interface.fd, pointer, strlen(pointer), 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } } }
    }
    private func notify(_ kind: String) {
        var destination = sockaddr_in(); destination.sin_len = UInt8(MemoryLayout<sockaddr_in>.size); destination.sin_family = sa_family_t(AF_INET); destination.sin_port = UInt16(1900).bigEndian; destination.sin_addr.s_addr = inet_addr("239.255.255.250")
        for interface in interfaces { for (target, usn) in targets {
            let extra = kind == "ssdp:alive" ? "CACHE-CONTROL: max-age=180\r\nLOCATION: http://\(interface.address):\(port)/description.xml\r\nSERVER: Darwin/1.0 UPnP/1.0 IINA-DLNA/1.0\r\n" : ""
            send("NOTIFY * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nNT: \(target)\r\nNTS: \(kind)\r\nUSN: \(usn)\r\n\(extra)\r\n", interface: interface, destination: destination)
        } }
    }
    private func receive() {
        for interface in interfaces {
            // Bound work per tick to avoid a datagram flood starving shutdown.
            for _ in 0..<16 {
                var bytes = [UInt8](repeating: 0, count: 8192); var peer = sockaddr_in(); var count = socklen_t(MemoryLayout<sockaddr_in>.size)
                let n = withUnsafeMutablePointer(to: &peer) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { recvfrom(interface.fd, &bytes, bytes.count, 0, $0, &count) } }
                guard n > 0 else { break }
                guard let text = String(bytes: bytes.prefix(n), encoding: .utf8), text.hasPrefix("M-SEARCH * HTTP/1.1\r\n") else { continue }
                var headers: [String: String] = [:]
                for line in text.components(separatedBy: "\r\n").dropFirst() { if let colon = line.firstIndex(of: ":") { headers[line[..<colon].lowercased()] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces) } }
                guard headers["man"]?.lowercased() == "\"ssdp:discover\"", let st = headers["st"], let mx = Int(headers["mx"] ?? ""), mx > 0 else { continue }
                for (target, usn) in targets where st == "ssdp:all" || st == target {
                    let message = "HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=180\r\nEXT:\r\nLOCATION: http://\(interface.address):\(port)/description.xml\r\nSERVER: Darwin/1.0 UPnP/1.0 IINA-DLNA/1.0\r\nST: \(target)\r\nUSN: \(usn)\r\n\r\n"
                    queue.asyncAfter(deadline: .now() + Double.random(in: 0...Double(min(mx, 3)))) { [weak self] in guard let self = self, self.running else { return }; self.send(message, interface: interface, destination: peer) }
                }
            }
        }
    }
}
