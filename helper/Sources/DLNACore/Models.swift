import Foundation

public struct DLNAError: LocalizedError {
    public let key: String
    public let parameters: [String: String]
    public init(_ key: String, _ parameters: [String: String] = [:]) {
        self.key = key
        self.parameters = parameters
    }
    public var message: String {
        let pattern = try! NSRegularExpression(pattern: "\\{(\\w+)\\}")
        let source = key as NSString
        var result = key
        for match in pattern.matches(in: key, range: NSRange(location: 0, length: source.length)).reversed() {
            let name = source.substring(with: match.range(at: 1))
            if let value = parameters[name], let range = Range(match.range, in: result) {
                result.replaceSubrange(range, with: value)
            }
        }
        return result
    }
    public var errorDescription: String? { message }
}

public struct HelperIssue: Codable {
    public let error: String
    public let errorCode: String
    public let errorParams: [String: String]
    public let host: String?

    public init(_ error: Error, host: String? = nil) {
        self.error = error.localizedDescription
        self.errorCode = (error as? DLNAError)?.key ?? ""
        self.errorParams = (error as? DLNAError)?.parameters ?? [:]
        self.host = host
    }
}

public struct MediaServer: Codable {
    public let id: String
    public let name: String
    public let location: String
    public let controlURL: String
    public let serviceType: String
    public let baseURL: String
}

public struct MediaEntry: Codable {
    public let id: String
    public let parentID: String
    public let title: String
    public let titleIsFallback: Bool
    public let isContainer: Bool
    public let childCount: Int?
    public let mediaClass: String
    public let url: String?
    public let duration: String?
    public let size: String?
    public let mimeType: String?
}

public struct BrowsePage: Codable {
    public let entries: [MediaEntry]
    public let numberReturned: Int
    public let totalMatches: Int
    public let start: Int
}

public func httpURL(_ value: String, relativeTo base: URL? = nil) throws -> URL {
    guard let url = URL(string: value, relativeTo: base)?.absoluteURL,
          let components = URLComponents(url: url, resolvingAgainstBaseURL: true),
          ["http", "https"].contains(components.scheme?.lowercased() ?? ""),
          let host = components.host, !host.isEmpty,
          components.user == nil, components.password == nil,
          components.fragment == nil,
          components.port.map({ (1...65535).contains($0) }) ?? true else {
        throw DLNAError("The URL must use HTTP/HTTPS and contain no credentials or fragment.")
    }
    return url
}

public func serverLocation(_ input: String) throws -> URL {
    var value = input.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { throw DLNAError("Enter a server address.") }
    if !value.contains("://") {
        // Only host[:port][/path] is shorthand; never reinterpret another URL scheme.
        if value.contains(":"), !value.hasPrefix("[") {
            let hostPort = value.split(separator: "/", maxSplits: 1)[0].split(separator: ":", omittingEmptySubsequences: false)
            guard hostPort.count == 2, Int(hostPort[1]) != nil else {
                throw DLNAError("Invalid address. Example: http://192.168.1.8:8200/rootDesc.xml")
            }
        }
        value = "http://" + value
    }
    let url = try httpURL(value)
    guard var components = URLComponents(url: url, resolvingAgainstBaseURL: true) else {
        throw DLNAError("Unable to parse the server address.")
    }
    if components.path.isEmpty || components.path == "/" { components.path = "/rootDesc.xml" }
    guard let result = components.url else { throw DLNAError("Unable to parse the server address.") }
    return result
}

public func escapeXML(_ value: String) -> String {
    value.replacingOccurrences(of: "&", with: "&amp;")
        .replacingOccurrences(of: "<", with: "&lt;")
        .replacingOccurrences(of: ">", with: "&gt;")
        .replacingOccurrences(of: "\"", with: "&quot;")
        .replacingOccurrences(of: "'", with: "&apos;")
}

public func browseEnvelope(objectID: String, start: Int, count: Int, serviceType: String) -> String {
    """
    <?xml version="1.0" encoding="utf-8"?>
    <s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>
    <u:Browse xmlns:u="\(escapeXML(serviceType))"><ObjectID>\(escapeXML(objectID))</ObjectID><BrowseFlag>BrowseDirectChildren</BrowseFlag><Filter>*</Filter><StartingIndex>\(start)</StartingIndex><RequestedCount>\(count)</RequestedCount><SortCriteria></SortCriteria></u:Browse>
    </s:Body></s:Envelope>
    """
}
