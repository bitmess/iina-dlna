import Foundation

final class XMLNode {
    let name: String
    let namespaceURI: String
    let attributes: [String: String]
    var text = ""
    var children: [XMLNode] = []
    init(_ name: String, _ attributes: [String: String], namespaceURI: String = "") {
        self.namespaceURI = namespaceURI
        self.name = name
        self.attributes = attributes
    }
    func child(_ name: String) -> XMLNode? { children.first { $0.name == name } }
    func value(_ name: String) -> String { child(name)?.text.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
    func first(_ name: String) -> XMLNode? {
        if self.name == name { return self }
        for child in children { if let match = child.first(name) { return match } }
        return nil
    }
}

final class TreeParser: NSObject, XMLParserDelegate {
    var root: XMLNode?
    var stack: [XMLNode] = []
    var failure: String?

    static func parse(_ data: Data) throws -> XMLNode {
        guard data.count <= 8 * 1024 * 1024 else { throw DLNAError("XML response is too large.") }
        // UPnP documents do not need DTDs. Reject declarations even in UTF-16 input.
        let inspection = String(decoding: data, as: UTF8.self).replacingOccurrences(of: "\0", with: "").uppercased()
        guard !inspection.contains("<!DOCTYPE"), !inspection.contains("<!ENTITY") else {
            throw DLNAError("XML containing DTDs or external entities is not allowed.")
        }
        let delegate = TreeParser()
        let parser = XMLParser(data: data)
        parser.shouldProcessNamespaces = true
        parser.shouldResolveExternalEntities = false
        parser.externalEntityResolvingPolicy = .never
        parser.delegate = delegate
        guard parser.parse(), let root = delegate.root, delegate.failure == nil else {
            throw DLNAError(delegate.failure ?? "The server returned invalid XML.")
        }
        return root
    }

    func parser(_ parser: XMLParser, didStartElement elementName: String, namespaceURI: String?, qualifiedName qName: String?, attributes attributeDict: [String: String]) {
        guard stack.count < 64 else {
            failure = "XML nesting is too deep."
            parser.abortParsing()
            return
        }
        let node = XMLNode(elementName, attributeDict, namespaceURI: namespaceURI ?? "")
        if let parent = stack.last { parent.children.append(node) } else { root = node }
        stack.append(node)
    }
    func parser(_ parser: XMLParser, foundCharacters string: String) { stack.last?.text += string }
    func parser(_ parser: XMLParser, foundCDATA CDATABlock: Data) {
        stack.last?.text += String(decoding: CDATABlock, as: UTF8.self)
    }
    func parser(_ parser: XMLParser, didEndElement elementName: String, namespaceURI: String?, qualifiedName qName: String?) {
        if !stack.isEmpty { stack.removeLast() }
    }
}

public enum ProtocolParser {
    public static func device(_ data: Data, location: URL) throws -> MediaServer {
        let root = try TreeParser.parse(data)
        let baseText = root.value("URLBase")
        let base = baseText.isEmpty ? location : try httpURL(baseText)
        func findService(_ node: XMLNode) -> (XMLNode, XMLNode)? {
            if node.name == "device", let services = node.child("serviceList") {
                for service in services.children where service.name == "service" {
                    let type = service.value("serviceType")
                    let prefix = "urn:schemas-upnp-org:service:ContentDirectory:"
                    if type.hasPrefix(prefix), let version = Int(type.dropFirst(prefix.count)), version > 0 {
                        return (node, service)
                    }
                }
            }
            for child in node.children { if let match = findService(child) { return match } }
            return nil
        }
        guard let (device, service) = findService(root), !service.value("controlURL").isEmpty else {
            throw DLNAError("The device has no DLNA ContentDirectory service. Enter its device description XML URL.")
        }
        let control = try httpURL(service.value("controlURL"), relativeTo: base)
        let name = device.value("friendlyName")
        let udn = device.value("UDN")
        return MediaServer(id: udn.isEmpty ? location.absoluteString : udn,
                           name: name.isEmpty ? (location.host ?? "DLNA server") : name,
                           location: location.absoluteString, controlURL: control.absoluteString,
                           serviceType: service.value("serviceType"), baseURL: base.absoluteString)
    }

    public static func browse(_ data: Data, baseURL: URL, start: Int) throws -> BrowsePage {
        let root = try TreeParser.parse(data)
        if let fault = root.first("Fault") {
            let description = fault.first("errorDescription")?.text ?? fault.value("faultstring")
            let code = fault.first("errorCode")?.text ?? ""
            throw DLNAError("DLNA error {code}: {detail}", ["code": code, "detail": description])
        }
        guard let response = root.first("BrowseResponse"), let result = response.child("Result"),
              let returned = Int(response.value("NumberReturned")), returned >= 0,
              let total = Int(response.value("TotalMatches")), total >= 0 else {
            throw DLNAError("The Browse response is missing valid results or pagination information.")
        }
        let didl: XMLNode
        if let nested = result.child("DIDL-Lite") { didl = nested }
        else {
            let text = result.text.trimmingCharacters(in: .whitespacesAndNewlines)
            if text.isEmpty && returned == 0 {
                return BrowsePage(entries: [], numberReturned: 0, totalMatches: total, start: start)
            }
            didl = try TreeParser.parse(Data(text.utf8))
        }
        guard didl.name == "DIDL-Lite" else { throw DLNAError("The server did not return a DIDL-Lite directory.") }
        let nodes = didl.children.filter { ["container", "item"].contains($0.name) }
        guard returned == nodes.count else { throw DLNAError("Entry count does not match the server pagination information.") }
        let entries = nodes.map { node -> MediaEntry in
            let container = node.name == "container"
            let mediaClass = node.value("class")
            let resources = node.children.filter { $0.name == "res" }
            let candidates = resources.compactMap { resource -> (XMLNode, URL, String, Int)? in
                let fields = (resource.attributes["protocolInfo"] ?? "").split(separator: ":", maxSplits: 3, omittingEmptySubsequences: false).map(String.init)
                guard fields.count == 4, fields[0].lowercased() == "http-get",
                      let url = try? httpURL(resource.text.trimmingCharacters(in: .whitespacesAndNewlines), relativeTo: baseURL) else { return nil }
                let mime = fields[2].lowercased()
                guard !mime.hasPrefix("image/"), !mime.hasPrefix("text/"),
                      mime.hasPrefix("video/") || mime.hasPrefix("audio/") ||
                      mediaClass.hasPrefix("object.item.videoItem") || mediaClass.hasPrefix("object.item.audioItem") else { return nil }
                var score = mime.hasPrefix("video/") ? 30 : (mime.hasPrefix("audio/") ? 20 : 10)
                if fields[3].contains("DLNA.ORG_CI=1") { score -= 5 }
                return (resource, url, mime, score)
            }
            let best = container ? nil : candidates.max { $0.3 < $1.3 }
            let title = node.value("title")
            return MediaEntry(id: node.attributes["id"] ?? "", parentID: node.attributes["parentID"] ?? "0",
                              title: title.isEmpty ? "Untitled" : title, titleIsFallback: title.isEmpty, isContainer: container,
                              childCount: node.attributes["childCount"].flatMap(Int.init), mediaClass: mediaClass,
                              url: best?.1.absoluteString, duration: best?.0.attributes["duration"],
                              size: best?.0.attributes["size"], mimeType: best?.2)
        }
        return BrowsePage(entries: entries, numberReturned: returned, totalMatches: total, start: start)
    }
}
