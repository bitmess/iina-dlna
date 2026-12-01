import Foundation
import Darwin

struct Request {
    let method: String
    let path: String
    let headers: [String: String]
    let body: Data
    static func parse(_ data: Data) throws -> Request? {
        guard data.count <= 1_114_112 else { throw ServiceError.invalid }
        guard let end = data.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        guard end.lowerBound <= 65_536, let head = String(data: data[..<end.lowerBound], encoding: .utf8) else { throw ServiceError.invalid }
        let lines = head.components(separatedBy: "\r\n")
        let first = lines[0].split(separator: " ")
        guard first.count == 3, first[2] == "HTTP/1.1" || first[2] == "HTTP/1.0", first[1].hasPrefix("/") else { throw ServiceError.invalid }
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { throw ServiceError.invalid }
            let key = line[..<colon].lowercased()
            guard !key.isEmpty, headers[key] == nil else { throw ServiceError.invalid }
            headers[key] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        }
        guard headers["transfer-encoding"] == nil else { throw ServiceError.invalid }
        let length: Int
        if let raw = headers["content-length"] { guard let n = Int(raw), n >= 0, n <= 1_048_576 else { throw ServiceError.invalid }; length = n } else { length = 0 }
        guard data.count >= end.upperBound + length else { return nil }
        guard data.count == end.upperBound + length else { throw ServiceError.invalid }
        return Request(method: String(first[0]), path: String(first[1]), headers: headers, body: data.subdata(in: end.upperBound..<(end.upperBound + length)))
    }
}

enum ServiceError: Error { case invalid, unavailable }
struct ByteRange: Equatable {
    let start: Int64
    let end: Int64
    static func parse(_ value: String?, size: Int64) throws -> ByteRange? {
        guard let value = value else { return nil }
        guard value.hasPrefix("bytes="), !value.contains(","), size > 0 else { throw ServiceError.invalid }
        let parts = value.dropFirst(6).split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 2 else { throw ServiceError.invalid }
        if parts[0].isEmpty {
            guard let n = Int64(parts[1]), n > 0 else { throw ServiceError.invalid }
            return ByteRange(start: max(0, size - n), end: size - 1)
        }
        guard let start = Int64(parts[0]), start >= 0, start < size else { throw ServiceError.invalid }
        let end: Int64
        if parts[1].isEmpty { end = size - 1 } else { guard let n = Int64(parts[1]), n >= start else { throw ServiceError.invalid }; end = min(n, size - 1) }
        return ByteRange(start: start, end: end)
    }
}
struct Response {
    var status = 200
    var headers: [String: String] = [:]
    var body = Data()
    var file: (Int32, Int64, Int64)? = nil
    var streamIsAuthorized: (() -> Bool)? = nil
    static func json(_ value: Any) -> Response { Response(headers: ["Content-Type": "application/json"], body: (try? JSONSerialization.data(withJSONObject: value)) ?? Data()) }
    static func xml(_ data: Data, status: Int = 200) -> Response { Response(status: status, headers: ["Content-Type": "text/xml; charset=utf-8"], body: data) }
}

/// Separate pools keep LAN streams and pending SOAP commands from taking admin workers.
/// Admission and release may be called from different connection workers.
final class ConnectionAdmission {
    enum Pool { case local, lan }
    private let lock = NSLock()
    private let localLimit: Int
    private let lanLimit: Int
    private var localCount = 0
    private var lanCount = 0
    init(local: Int = 4, lan: Int = 16) { localLimit = local; lanLimit = lan }
    func acquire(peer: String) -> Pool? {
        lock.lock(); defer { lock.unlock() }
        if peer.hasPrefix("127.") {
            guard localCount < localLimit else { return nil }; localCount += 1; return .local
        }
        guard lanCount < lanLimit else { return nil }; lanCount += 1; return .lan
    }
    func release(_ pool: Pool) {
        lock.lock(); defer { lock.unlock() }
        switch pool { case .local: localCount -= 1; case .lan: lanCount -= 1 }
    }
}

/// Monotonic, absolute deadline: receiving another byte never extends a request's budget.
struct RequestReadBudget {
    let deadline: UInt64
    init(start: UInt64 = DispatchTime.now().uptimeNanoseconds, seconds: UInt64 = 5) {
        deadline = start + seconds * 1_000_000_000
    }
    func remainingMilliseconds(now: UInt64 = DispatchTime.now().uptimeNanoseconds) -> Int32 {
        guard now < deadline else { return 0 }
        return Int32(min(UInt64(Int32.max), max(1, (deadline - now) / 1_000_000)))
    }
}

/// Each accepted connection has one worker. The router owns its own synchronization.
final class HTTPServer {
    let fd: Int32
    private(set) var port: UInt16 = 0
    private let lock = NSLock()
    private var stopped = false
    private var clients = Set<Int32>()
    init() throws {
        fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw ServiceError.unavailable }
        var one: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, socklen_t(MemoryLayout.size(ofValue: one)))
        var address = sockaddr_in(); address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size); address.sin_family = sa_family_t(AF_INET); address.sin_port = 0; address.sin_addr.s_addr = INADDR_ANY
        let result = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        guard result == 0, listen(fd, 32) == 0 else { close(fd); throw ServiceError.unavailable }
        var count = socklen_t(MemoryLayout<sockaddr_in>.size)
        withUnsafeMutablePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { _ = getsockname(fd, $0, &count) } }
        port = UInt16(bigEndian: address.sin_port)
    }
    func stop() { lock.lock(); defer { lock.unlock() }; if !stopped { stopped = true; shutdown(fd, SHUT_RDWR); close(fd); for client in clients { shutdown(client, SHUT_RDWR) } } }
    func run(route: @escaping (Request, String, String?) -> Response) {
        let admission = ConnectionAdmission()
        while true {
            var address = sockaddr_in(); var count = socklen_t(MemoryLayout<sockaddr_in>.size)
            let client = withUnsafeMutablePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { accept(fd, $0, &count) } }
            if client < 0 { break }
            let peer = String(cString: inet_ntoa(address.sin_addr))
            guard let pool = admission.acquire(peer: peer) else { close(client); continue }
            lock.lock(); if stopped { lock.unlock(); close(client); admission.release(pool); break }; clients.insert(client); lock.unlock()
            var local = sockaddr_in(); var localCount = socklen_t(MemoryLayout<sockaddr_in>.size)
            let localResult = withUnsafeMutablePointer(to: &local) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(client, $0, &localCount) } }
            let localAddress = localResult == 0 ? String(cString: inet_ntoa(local.sin_addr)) : nil
            let readBudget = RequestReadBudget()
            DispatchQueue.global().async {
                defer { self.lock.lock(); self.clients.remove(client); close(client); self.lock.unlock(); admission.release(pool) }
                var timeout = timeval(tv_sec: 5, tv_usec: 0); var one: Int32 = 1
                setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout.size(ofValue: timeout)))
                setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout.size(ofValue: timeout)))
                setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout.size(ofValue: one)))
                var data = Data(); var request: Request?
                do {
                    while request == nil {
                        let remaining = readBudget.remainingMilliseconds()
                        guard remaining > 0 else { return }
                        var descriptor = pollfd(fd: client, events: Int16(POLLIN), revents: 0)
                        let ready = poll(&descriptor, 1, remaining)
                        if ready < 0 && errno == EINTR { continue }
                        guard ready > 0, descriptor.revents & Int16(POLLIN) != 0 else { return }
                        var buffer = [UInt8](repeating: 0, count: 8192)
                        let n = recv(client, &buffer, buffer.count, 0)
                        if n <= 0 || readBudget.remainingMilliseconds() == 0 { return }
                        data.append(contentsOf: buffer.prefix(n)); request = try Request.parse(data)
                    }
                } catch { Self.send(Response(status: 400), client: client, head: false); return }
                guard let req = request else { return }
                Self.send(route(req, peer, localAddress), client: client, head: req.method == "HEAD")
            }
        }
    }
    private static func write(_ data: Data, to fd: Int32) -> Bool {
        data.withUnsafeBytes { raw in
            var sent = 0
            while sent < raw.count { let n = Darwin.send(fd, raw.baseAddress!.advanced(by: sent), raw.count - sent, 0); if n <= 0 { return false }; sent += n }
            return true
        }
    }
    private static func send(_ response: Response, client: Int32, head: Bool) {
        defer { if let file = response.file { close(file.0) } }
        let reasons = [200:"OK",206:"Partial Content",400:"Bad Request",401:"Unauthorized",403:"Forbidden",404:"Not Found",405:"Method Not Allowed",412:"Precondition Failed",416:"Range Not Satisfiable",500:"Internal Server Error",503:"Service Unavailable"]
        var headers = response.headers
        headers["Content-Length"] = String(response.file?.2 ?? Int64(response.body.count)); headers["Connection"] = "close"
        let header = "HTTP/1.1 \(response.status) \(reasons[response.status] ?? "Error")\r\n" + headers.sorted(by: { $0.key < $1.key }).map { "\($0.key): \($0.value)\r\n" }.joined() + "\r\n"
        guard write(Data(header.utf8), to: client), !head else { return }
        if let (fd, offset, length) = response.file {
            var cursor = offset; var remaining = length
            while remaining > 0 {
                guard response.streamIsAuthorized?() ?? true else { return }
                var bytes = [UInt8](repeating: 0, count: Int(min(65_536, remaining)))
                let n = pread(fd, &bytes, bytes.count, off_t(cursor))
                guard n > 0, write(Data(bytes.prefix(n)), to: client) else { return }
                cursor += Int64(n); remaining -= Int64(n)
            }
        } else { _ = write(response.body, to: client) }
    }
}
