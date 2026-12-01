import Foundation
import CoreFoundation

public struct UPnPRenderer: Codable {
    public let id: String
    public let name: String
    public let location: String
    public let avTransportURL: String?
    public let renderingControlURL: String?
    public let connectionManagerURL: String?
    public let avTransportType: String?
    public let renderingControlType: String?
    public let connectionManagerType: String?
}

public enum RendererClient {
    public static func discover(seconds: Double = 2) throws -> [UPnPRenderer] {
        let locations = try SSDPDiscovery.locations(seconds: seconds, searchTargets: ["urn:schemas-upnp-org:device:MediaRenderer:1", "urn:schemas-upnp-org:service:AVTransport:1"])
        let result = DiscoveryProbe.collect(locations) { location, timeout in try describe(location, timeout: timeout) }
        var seen = Set<String>()
        return result.values.filter { seen.insert($0.id).inserted }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }
    public static func describe(_ location: URL, timeout: TimeInterval? = nil) throws -> UPnPRenderer {
        let url = try httpURL(location.absoluteString)
        return try description(HTTPTransport.sendDetailed(url: url, method: "GET", headers: [:], body: nil, timeout: timeout))
    }
    static func description(_ response: HTTPTransport.Response) throws -> UPnPRenderer {
        guard (200..<300).contains(response.status) else { throw DLNAError("Failed to read device description: HTTP {status}.", ["status":String(response.status)]) }
        return try parseDescription(response.data, location: response.url)
    }
    public static func parseDescription(_ data: Data, location: URL) throws -> UPnPRenderer {
        let root = try TreeParser.parse(data)
        let base = root.value("URLBase").isEmpty ? location : try httpURL(root.value("URLBase"))
        func renderer(_ node: XMLNode) -> XMLNode? {
            if node.name == "device", node.value("deviceType").hasPrefix("urn:schemas-upnp-org:device:MediaRenderer:"), let version = Int(node.value("deviceType").split(separator: ":").last ?? ""), version > 0 { return node }
            for child in node.children { if let found = renderer(child) { return found } }
            return nil
        }
        guard let device = renderer(root) else { throw DLNAError("The device has no MediaRenderer service.") }
        func service(_ name: String) throws -> (String?, String?) {
            let prefix = "urn:schemas-upnp-org:service:\(name):"
            let services = device.child("serviceList")?.children.filter { $0.name == "service" && $0.value("serviceType").hasPrefix(prefix) && Int($0.value("serviceType").dropFirst(prefix.count)).map({ $0 > 0 }) == true } ?? []
            let selected = services.max { (Int($0.value("serviceType").dropFirst(prefix.count)) ?? 0) < (Int($1.value("serviceType").dropFirst(prefix.count)) ?? 0) }
            guard let selected = selected, !selected.value("controlURL").isEmpty else { return (nil, nil) }
            return (try httpURL(selected.value("controlURL"), relativeTo: base).absoluteString, selected.value("serviceType"))
        }
        let av = try service("AVTransport"), rc = try service("RenderingControl"), cm = try service("ConnectionManager")
        guard av.0 != nil else { throw DLNAError("The renderer has no AVTransport service.") }
        return UPnPRenderer(id: device.value("UDN").isEmpty ? location.absoluteString : device.value("UDN"), name: device.value("friendlyName").isEmpty ? "MediaRenderer" : device.value("friendlyName"), location: location.absoluteString, avTransportURL: av.0, renderingControlURL: rc.0, connectionManagerURL: cm.0, avTransportType: av.1, renderingControlType: rc.1, connectionManagerType: cm.1)
    }
    public static func commands(action: String, arguments: [String: Any]) throws -> [SOAPAction] {
        func command(_ name: String, _ args: [String: String] = [:], rendering: Bool = false) -> SOAPAction {
            SOAPAction(serviceType: "urn:schemas-upnp-org:service:\(rendering ? "RenderingControl" : "AVTransport"):1", name: name, arguments: ["InstanceID":"0"].merging(args) { _, new in new })
        }
        func number(_ key: String, maximum: Double) throws -> Double {
            guard let number = arguments[key] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue.isFinite, (0...maximum).contains(number.doubleValue) else { throw DLNAError("Invalid renderer command arguments.") }
            return number.doubleValue
        }
        switch action {
        case "cast":
            guard let text = arguments["url"] as? String else { throw DLNAError("Invalid renderer command arguments.") }
            let url = try httpURL(text).absoluteString
            let title = arguments["title"] as? String ?? "Media"
            let mime = arguments["mimeType"] as? String ?? "application/octet-stream"
            guard title.utf8.count <= 8192, mime.range(of: "^[a-zA-Z0-9.+_-]+/[a-zA-Z0-9.+_-]+$", options: .regularExpression) != nil, url.utf8.count <= 16384 else { throw DLNAError("Invalid renderer command arguments.") }
            let mediaClass = mime.hasPrefix("audio/") ? "object.item.audioItem.musicTrack" : "object.item.videoItem"
            let metadata = "<DIDL-Lite xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\"><item id=\"0\" parentID=\"-1\" restricted=\"1\"><dc:title>\(escapeXML(title))</dc:title><upnp:class>\(mediaClass)</upnp:class><res protocolInfo=\"http-get:*:\(escapeXML(mime)):*\">\(escapeXML(url))</res></item></DIDL-Lite>"
            return [command("SetAVTransportURI", ["CurrentURI":url,"CurrentURIMetaData":metadata]), command("Play", ["Speed":"1"])]
        case "play": return [command("Play", ["Speed":"1"])]
        case "pause": return [command("Pause")]
        case "stop": return [command("Stop")]
        case "next": return [command("Next")]
        case "previous": return [command("Previous")]
        case "seek":
            let seconds = Int(try number("seconds", maximum: 359999999))
            return [command("Seek", ["Unit":"REL_TIME","Target":String(format:"%02d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)])]
        case "volume":
            let volume = try number("volume", maximum:100)
            guard volume.rounded() == volume else { throw DLNAError("Invalid renderer command arguments.") }
            return [command("SetVolume", ["Channel":"Master","DesiredVolume":String(Int(volume))], rendering:true)]
        case "mute":
            guard let value = arguments["muted"] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() else { throw DLNAError("Invalid renderer command arguments.") }
            return [command("SetMute", ["Channel":"Master","DesiredMute":value.boolValue ? "1" : "0"], rendering:true)]
        case "status": return [command("GetTransportInfo"), command("GetPositionInfo"), command("GetVolume", ["Channel":"Master"], rendering:true), command("GetMute", ["Channel":"Master"], rendering:true)]
        default: throw DLNAError("Unsupported renderer command.")
        }
    }
    public static func perform(location: URL, action: String, arguments: [String: Any]) throws -> [String: String] {
        let commands = try commands(action: action, arguments: arguments)
        let renderer = try describe(location)
        var result: [String: String] = [:]
        for command in commands {
            let rendering = command.serviceType.contains(":RenderingControl:")
            guard let endpoint = rendering ? renderer.renderingControlURL : renderer.avTransportURL,
                  let type = rendering ? renderer.renderingControlType : renderer.avTransportType else {
                if action == "status", rendering { continue }
                throw DLNAError("The renderer does not support the requested service.")
            }
            let actual = SOAPAction(serviceType: type, name: command.name, arguments: command.arguments)
            let (data, status) = try HTTPTransport.send(url: try httpURL(endpoint), method:"POST", headers:["Content-Type":"text/xml; charset=\"utf-8\"", "SOAPAction":"\"\(type)#\(actual.name)\""], body:UPnPXML.request(actual))
            // Decode valid SOAP faults even when a renderer returns HTTP 200 for them.
            let values: [String: String]
            do { values = try UPnPXML.responseValues(data, serviceType:type, action:actual.name) }
            catch {
                if (error as? DLNAError)?.key == "DLNA error {code}: {detail}" { throw error }
                guard (200..<300).contains(status) else { throw DLNAError("Renderer request failed: HTTP {status}.", ["status":String(status)]) }
                throw error
            }
            guard (200..<300).contains(status) else { throw DLNAError("Renderer request failed: HTTP {status}.", ["status":String(status)]) }
            result.merge(values) { _, new in new }
        }
        return result
    }
}

