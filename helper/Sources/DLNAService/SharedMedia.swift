import Foundation
import Darwin

func xmlEscape(_ s: String) -> String { s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;").replacingOccurrences(of: "'", with: "&apos;") }
func randomID() -> String { UUID().uuidString.lowercased() + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "") }
final class SharedMedia {
    static let protocolInfo = "http-get:*:video/mp4:*,http-get:*:video/x-matroska:*,http-get:*:video/quicktime:*,http-get:*:video/x-msvideo:*,http-get:*:video/webm:*,http-get:*:audio/mpeg:*,http-get:*:audio/mp4:*,http-get:*:audio/flac:*,http-get:*:audio/wav:*,http-get:*:audio/ogg:*,http-get:*:image/jpeg:*,http-get:*:image/png:*"
    let id = UUID().uuidString.lowercased()
    let capability = randomID()
    let title: String
    let mime: String
    let size: Int64
    let fd: Int32
    let host: String
    static let mimeTypes = ["mp4":"video/mp4","m4v":"video/mp4","mkv":"video/x-matroska","mov":"video/quicktime","avi":"video/x-msvideo","webm":"video/webm","mp3":"audio/mpeg","m4a":"audio/mp4","flac":"audio/flac","wav":"audio/wav","ogg":"audio/ogg","jpg":"image/jpeg","jpeg":"image/jpeg","png":"image/png"]
    static func mediaType(name: String) -> String? { mimeTypes[URL(fileURLWithPath: name).pathExtension.lowercased()] }
    static func displayName(_ name: String) -> String {
        String(String.UnicodeScalarView(name.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) })).prefix(240).description
    }
    convenience init(path: String, host: String) throws {
        let file = open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard file >= 0 else { throw ServiceError.invalid }
        try self.init(ownedDescriptor: file, name: URL(fileURLWithPath: path).lastPathComponent, host: host)
    }
    /// Consumes the descriptor on both success and failure.
    init(ownedDescriptor file: Int32, name: String, host: String) throws {
        var statbuf = stat()
        guard fstat(file, &statbuf) == 0, statbuf.st_mode & S_IFMT == S_IFREG,
              let type = Self.mediaType(name: name) else { close(file); throw ServiceError.invalid }
        self.fd = file; self.size = statbuf.st_size; self.title = Self.displayName(name); self.mime = type; self.host = host
    }
    enum FolderError: Error { case invalid, empty, capacity }
    /// Every component is opened relative to its pinned parent; neither ancestors nor entries follow symlinks.
    static func selectedFolder(path: String, host: String, capacity: Int) throws -> (title: String, items: [SharedMedia]) {
        guard path.hasPrefix("/"), !path.utf8.contains(0) else { throw FolderError.invalid }
        let components = path.split(separator: "/").map(String.init)
        guard !components.isEmpty, components.allSatisfy({ $0 != "." && $0 != ".." }) else { throw FolderError.invalid }
        var directory = open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard directory >= 0 else { throw FolderError.invalid }
        for component in components {
            let next = openat(directory, component, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            close(directory)
            guard next >= 0 else { throw FolderError.invalid }
            directory = next
        }
        guard let stream = fdopendir(directory) else { close(directory); throw FolderError.invalid }
        defer { closedir(stream) }
        var entries: [(name: String, item: SharedMedia)] = []
        while true {
            errno = 0
            guard let entry = readdir(stream) else {
                guard errno == 0 else { throw FolderError.invalid }
                break
            }
            let name = withUnsafePointer(to: &entry.pointee.d_name) {
                $0.withMemoryRebound(to: CChar.self, capacity: Int(entry.pointee.d_namlen) + 1) { String(validatingUTF8: $0) }
            }
            guard let name = name, !name.hasPrefix("."), let type = mediaType(name: name), type.hasPrefix("audio/") || type.hasPrefix("video/") else { continue }
            var info = stat()
            guard fstatat(directory, name, &info, AT_SYMLINK_NOFOLLOW) == 0 else { throw FolderError.invalid }
            guard info.st_mode & S_IFMT == S_IFREG else { continue }
            guard entries.count < capacity else { throw FolderError.capacity }
            let file = openat(directory, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
            guard file >= 0 else { throw FolderError.invalid }
            let item: SharedMedia
            do { item = try SharedMedia(ownedDescriptor: file, name: name, host: host) }
            catch { throw FolderError.invalid }
            entries.append((name, item))
        }
        guard !entries.isEmpty else { throw FolderError.empty }
        entries.sort {
            let comparison = $0.name.localizedStandardCompare($1.name)
            return comparison == .orderedSame ? $0.name.utf8.lexicographicallyPrecedes($1.name.utf8) : comparison == .orderedAscending
        }
        return (displayName(components.last!), entries.map { $0.item })
    }
    deinit { close(fd) }
    var path: String { "/media/\(capability)/\(title.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "media")" }
    func url(port: UInt16, host override: String? = nil) -> String { "http://\(override ?? host):\(port)\(path)" }
    func publicValue(port: UInt16, host: String? = nil) -> [String: Any] { ["id":id,"title":title,"size":size,"mimeType":mime,"url":url(port: port, host: host)] }
    func didl(port: UInt16, host: String? = nil) -> String { "<item id=\"\(id)\" parentID=\"0\" restricted=\"1\"><dc:title>\(xmlEscape(title))</dc:title><upnp:class>object.item.\(mime.hasPrefix("audio") ? "audioItem.musicTrack" : mime.hasPrefix("image") ? "imageItem.photo" : "videoItem")</upnp:class><res protocolInfo=\"http-get:*:\(mime):*\" size=\"\(size)\">\(xmlEscape(url(port: port, host: host)))</res></item>" }
    func response(_ request: Request) -> Response {
        guard request.method == "GET" || request.method == "HEAD" else { return Response(status: 405) }
        do {
            let range = try ByteRange.parse(request.headers["range"], size: size)
            let duplicate = dup(fd); guard duplicate >= 0 else { return Response(status: 503) }
            let start = range?.start ?? 0; let length = range.map { $0.end - $0.start + 1 } ?? size
            var headers = ["Content-Type":mime,"Accept-Ranges":"bytes","contentFeatures.dlna.org":"DLNA.ORG_OP=01;DLNA.ORG_CI=0","transferMode.dlna.org":"Streaming"]
            if let r = range { headers["Content-Range"] = "bytes \(r.start)-\(r.end)/\(size)" }
            return Response(status: range == nil ? 200 : 206, headers: headers, file: (duplicate, start, length))
        } catch { return Response(status: 416, headers: ["Content-Range":"bytes */\(size)"]) }
    }
}
func activeIPv4() -> [String] {
    var pointer: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&pointer) == 0 else { return [] }; defer { freeifaddrs(pointer) }
    var values: [String] = []; var cursor = pointer
    while let entry = cursor {
        defer { cursor = entry.pointee.ifa_next }
        guard let address = entry.pointee.ifa_addr, address.pointee.sa_family == UInt8(AF_INET), entry.pointee.ifa_flags & UInt32(IFF_UP) != 0, entry.pointee.ifa_flags & UInt32(IFF_LOOPBACK) == 0, entry.pointee.ifa_flags & UInt32(IFF_MULTICAST) != 0 else { continue }
        let ip = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { String(cString: inet_ntoa($0.pointee.sin_addr)) }
        if !values.contains(ip) { values.append(ip) }
    }
    return values
}
func sourceIPv4(target: String?) -> String? {
    if let target = target, let url = URL(string: target), let host = url.host {
        var hints = addrinfo(); hints.ai_family = AF_INET; hints.ai_socktype = SOCK_DGRAM
        var result: UnsafeMutablePointer<addrinfo>?
        if getaddrinfo(host, "80", &hints, &result) == 0, let result = result {
            defer { freeaddrinfo(result) }
            let fd = socket(AF_INET, SOCK_DGRAM, 0)
            if fd >= 0 { defer { close(fd) }; if connect(fd, result.pointee.ai_addr, result.pointee.ai_addrlen) == 0 {
                var local = sockaddr_in(); var n = socklen_t(MemoryLayout<sockaddr_in>.size)
                let ok = withUnsafeMutablePointer(to: &local) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &n) } }
                if ok == 0 { return String(cString: inet_ntoa(local.sin_addr)) }
            } }
        }
    }
    return activeIPv4().first
}
