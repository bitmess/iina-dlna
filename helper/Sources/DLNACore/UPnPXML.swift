import Foundation

public struct SOAPAction {
    public let serviceType: String
    public let name: String
    public let arguments: [String: String]
    public init(serviceType: String, name: String, arguments: [String: String]) {
        self.serviceType = serviceType
        self.name = name
        self.arguments = arguments
    }
}

public enum UPnPXML {
    static let soapNamespace = "http://schemas.xmlsoap.org/soap/envelope/"
    static func body(_ data: Data) throws -> XMLNode {
        let root = try TreeParser.parse(data)
        guard root.name == "Envelope", root.namespaceURI == soapNamespace,
              root.children.filter({ $0.name == "Body" && $0.namespaceURI == soapNamespace }).count == 1,
              let body = root.children.first(where: { $0.name == "Body" && $0.namespaceURI == soapNamespace }), body.children.count == 1 else {
            throw DLNAError("Invalid SOAP envelope.")
        }
        return body.children[0]
    }
    static func values(_ node: XMLNode) throws -> [String: String] {
        var values: [String: String] = [:]
        for child in node.children {
            guard child.children.isEmpty, values[child.name] == nil, child.namespaceURI.isEmpty || child.namespaceURI == node.namespaceURI else { throw DLNAError("Invalid SOAP arguments.") }
            values[child.name] = child.text
        }
        return values
    }
    public static func action(_ data: Data) throws -> SOAPAction {
        let node = try body(data)
        let parts = node.namespaceURI.split(separator: ":")
        guard parts.count == 5, parts[0] == "urn", parts[1] == "schemas-upnp-org", parts[2] == "service",
              Int(parts[4]).map({ $0 > 0 }) == true, validName(node.name) else { throw DLNAError("Invalid SOAP action namespace.") }
        return SOAPAction(serviceType: node.namespaceURI, name: node.name, arguments: try values(node))
    }
    static func validName(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z_][A-Za-z0-9_.-]*$", options: .regularExpression) != nil
    }
    static func envelope(_ body: String) -> Data {
        Data("<?xml version=\"1.0\" encoding=\"utf-8\"?><s:Envelope xmlns:s=\"\(soapNamespace)\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body>\(body)</s:Body></s:Envelope>".utf8)
    }
    public static func response(serviceType: String, action: String, values: [String: String]) -> Data {
        guard validName(action), values.keys.allSatisfy(validName) else { return fault(code: 501, description: "Action Failed") }
        let service = serviceType.split(separator: ":").dropLast().last.map(String.init) ?? ""
        let schema = UPnPDeviceXML.scpd(service: service).flatMap { try? TreeParser.parse($0) }
        let declared = schema?.child("actionList")?.children.first { $0.value("name") == action }?.child("argumentList")?.children.filter { $0.value("direction") == "out" }.map { $0.value("name") } ?? []
        let keys = declared.filter { values[$0] != nil } + values.keys.filter { !declared.contains($0) }.sorted()
        let content = keys.map { "<\($0)>\(escapeXML(values[$0]!))</\($0)>" }.joined()
        return envelope("<u:\(action)Response xmlns:u=\"\(escapeXML(serviceType))\">\(content)</u:\(action)Response>")
    }
    public static func fault(code: Int, description: String) -> Data {
        envelope("<s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring><detail><UPnPError xmlns=\"urn:schemas-upnp-org:control-1-0\"><errorCode>\(code)</errorCode><errorDescription>\(escapeXML(description))</errorDescription></UPnPError></detail></s:Fault>")
    }
    public static func responseValues(_ data: Data, serviceType: String, action: String) throws -> [String: String] {
        let node = try body(data)
        if node.name == "Fault", node.namespaceURI == soapNamespace {
            throw DLNAError("DLNA error {code}: {detail}", ["code":node.first("errorCode")?.text ?? "", "detail":node.first("errorDescription")?.text ?? node.value("faultstring")])
        }
        guard node.name == action + "Response", node.namespaceURI == serviceType else { throw DLNAError("Invalid SOAP response action.") }
        return try values(node)
    }
    public static func request(_ action: SOAPAction) -> Data {
        guard validName(action.name), action.arguments.keys.allSatisfy(validName) else { return Data() }
        // InstanceID and service-specific input order matter to some legacy renderers.
        let orders = ["SetAVTransportURI":["InstanceID","CurrentURI","CurrentURIMetaData"], "Play":["InstanceID","Speed"], "Seek":["InstanceID","Unit","Target"], "SetVolume":["InstanceID","Channel","DesiredVolume"], "SetMute":["InstanceID","Channel","DesiredMute"]]
        let preferred = orders[action.name] ?? ["InstanceID","Channel"]
        let keys = preferred.filter { action.arguments[$0] != nil } + action.arguments.keys.filter { !preferred.contains($0) }.sorted()
        let values = keys.map { "<\($0)>\(escapeXML(action.arguments[$0]!))</\($0)>" }.joined()
        return envelope("<u:\(action.name) xmlns:u=\"\(escapeXML(action.serviceType))\">\(values)</u:\(action.name)>")
    }
}
