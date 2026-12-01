import XCTest
@testable import DLNACore

final class UPnPTests: XCTestCase {
    let transport = "urn:schemas-upnp-org:service:AVTransport:1"
    func testSOAPActionRequiresEnvelopeNamespaceAndUnambiguousArguments() throws {
        let data = Data("<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\"><s:Body><u:SetAVTransportURI xmlns:u=\"\(transport)\"><InstanceID>0</InstanceID><CurrentURI>http://host/a?x=1&amp;y=2</CurrentURI></u:SetAVTransportURI></s:Body></s:Envelope>".utf8)
        let action = try UPnPXML.action(data)
        XCTAssertEqual(action.name, "SetAVTransportURI")
        XCTAssertEqual(action.serviceType, transport)
        XCTAssertEqual(action.arguments["CurrentURI"], "http://host/a?x=1&y=2")
        for xml in ["<Envelope><Body><Play/></Body></Envelope>", "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\"><s:Body><u:Play xmlns:u=\"\(transport)\"><InstanceID>0</InstanceID><InstanceID>1</InstanceID></u:Play></s:Body></s:Envelope>", "<!DOCTYPE x><x/>"] {
            XCTAssertThrowsError(try UPnPXML.action(Data(xml.utf8)))
        }
    }
    func testResponseRoundTripAndFault() throws {
        let response = UPnPXML.response(serviceType: transport, action: "GetTransportInfo", values: ["CurrentTransportState":"PLAYING", "Value":"<&"])
        XCTAssertEqual(try UPnPXML.responseValues(response, serviceType: transport, action: "GetTransportInfo")["Value"], "<&")
        XCTAssertThrowsError(try UPnPXML.responseValues(UPnPXML.fault(code: 701, description: "Transition unavailable"), serviceType: transport, action: "Play")) {
            XCTAssertTrue($0.localizedDescription.contains("701"))
        }
    }
    func testEmbeddedRendererUsesItsOwnServiceVersionAndBaseURL() throws {
        let xml = "<root><URLBase>http://host/base/</URLBase><device><friendlyName>Server</friendlyName><deviceList><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:2</deviceType><friendlyName>TV</friendlyName><UDN>uuid:tv</UDN><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:3</serviceType><controlURL>av</controlURL></service></serviceList></device></deviceList></device></root>"
        let renderer = try RendererClient.parseDescription(Data(xml.utf8), location: URL(string:"http://host/root.xml")!)
        XCTAssertEqual(renderer.name, "TV")
        XCTAssertEqual(renderer.avTransportURL, "http://host/base/av")
        XCTAssertEqual(renderer.avTransportType, "urn:schemas-upnp-org:service:AVTransport:3")
    }
    func testCastCreatesOrderedEscapedCommandsAndControlsValidateArguments() throws {
        let commands = try RendererClient.commands(action: "cast", arguments: ["url":"http://host/a?x=1&y=2", "title":"A<&", "mimeType":"video/mp4"])
        XCTAssertEqual(commands.map(\.name), ["SetAVTransportURI", "Play"])
        XCTAssertTrue(commands[0].arguments["CurrentURIMetaData"]!.contains("A&lt;&amp;"))
        XCTAssertEqual(try RendererClient.commands(action:"seek", arguments:["seconds":65])[0].arguments["Target"], "00:01:05")
        for (action, args) in [("seek",["seconds": -1] as [String:Any]), ("volume",["volume":101]), ("mute",["muted":"true"]), ("cast",["url":"file:///movie"])] {
            XCTAssertThrowsError(try RendererClient.commands(action:action, arguments:args))
        }
    }
    func testDeviceDescriptionSeparatesUDNsAndMatchesServicePaths() throws {
        let xml = UPnPDeviceXML.description(name: "IINA & TV", serverID: "uuid:server", rendererID: "uuid:renderer", enableServer: true, enableRenderer: true)
        let renderer = try RendererClient.parseDescription(xml, location:URL(string:"http://host/description.xml")!)
        XCTAssertEqual(renderer.id, "uuid:renderer")
        XCTAssertEqual(renderer.avTransportURL, "http://host/upnp/renderer/AVTransport/control")
        let server = try ProtocolParser.device(xml, location:URL(string:"http://host/description.xml")!)
        XCTAssertEqual(server.id, "uuid:server")
        for service in ["AVTransport","RenderingControl","ConnectionManager","ContentDirectory"] {
            XCTAssertNotNil(UPnPDeviceXML.scpd(service:service))
        }
        XCTAssertNil(UPnPDeviceXML.scpd(service:"Unknown"))
    }
}

extension UPnPTests {
    func testSCPDArgumentsReferenceDeclaredVariablesAndAdvertiseOnlyImplementedActions() throws {
        let expected = ["ContentDirectory":["Browse","GetSearchCapabilities","GetSortCapabilities","GetSystemUpdateID"], "ConnectionManager":["GetProtocolInfo","GetCurrentConnectionIDs","GetCurrentConnectionInfo"], "AVTransport":["SetAVTransportURI","GetMediaInfo","GetTransportInfo","GetPositionInfo","GetDeviceCapabilities","GetTransportSettings","Stop","Play","Pause","Seek","Next","Previous","SetPlayMode"], "RenderingControl":["ListPresets","GetVolume","SetVolume","GetMute","SetMute"]]
        for (service, names) in expected {
            let root = try TreeParser.parse(XCTUnwrap(UPnPDeviceXML.scpd(service:service)))
            let actions = try XCTUnwrap(root.child("actionList")).children
            XCTAssertEqual(Set(actions.map { $0.value("name") }), Set(names))
            let variables = try XCTUnwrap(root.child("serviceStateTable")).children
            let declared = Set(variables.map { $0.value("name") })
            for action in actions {
                for argument in action.child("argumentList")?.children ?? [] {
                    XCTAssertTrue(declared.contains(argument.value("relatedStateVariable")))
                    XCTAssertTrue(["in","out"].contains(argument.value("direction")))
                }
            }
            if ["AVTransport","RenderingControl"].contains(service) {
                XCTAssertEqual(variables.first { $0.value("name") == "LastChange" }?.attributes["sendEvents"], "yes")
            }
        }
    }
    func testSOAPRequestsEscapeMetadataExactlyOnceAndPreserveArgumentOrder() throws {
        let command = try RendererClient.commands(action:"cast", arguments:["url":"http://host/movie.mp4", "title":"A<&", "mimeType":"video/mp4"])[0]
        let encoded = UPnPXML.request(command)
        let decoded = try UPnPXML.action(encoded)
        XCTAssertEqual(decoded.arguments, command.arguments)
        let xml = String(decoding:encoded, as:UTF8.self)
        XCTAssertLessThan(try XCTUnwrap(xml.range(of:"<CurrentURI>")) .lowerBound, try XCTUnwrap(xml.range(of:"<CurrentURIMetaData>")) .lowerBound)
    }
    func testSOAPRejectsWrongResponseNamespaceAndMultipleBodyActions() {
        XCTAssertThrowsError(try UPnPXML.responseValues(UPnPXML.response(serviceType:"wrong",action:"Play",values:[:]), serviceType:transport,action:"Play"))
        let xml = "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\"><s:Body><u:Play xmlns:u=\"\(transport)\"/><u:Stop xmlns:u=\"\(transport)\"/></s:Body></s:Envelope>"
        XCTAssertThrowsError(try UPnPXML.action(Data(xml.utf8)))
    }
    func testRendererOnlyDescriptionAndMissingRendererService() throws {
        let description = UPnPDeviceXML.description(name:"IINA DLNA",serverID:"uuid:s",rendererID:"uuid:r",enableServer:false,enableRenderer:true)
        XCTAssertEqual(try RendererClient.parseDescription(description,location:URL(string:"http://host/description.xml")!).id,"uuid:r")
        XCTAssertThrowsError(try ProtocolParser.device(description,location:URL(string:"http://host/description.xml")!))
        XCTAssertThrowsError(try RendererClient.parseDescription(UPnPDeviceXML.description(name:"IINA DLNA",serverID:"uuid:s",rendererID:"uuid:r",enableServer:true,enableRenderer:false),location:URL(string:"http://host/description.xml")!))
    }
}

extension UPnPTests {
    func testSOAPResponseFollowsSCPDArgumentOrder() throws {
        let xml = String(decoding: UPnPXML.response(serviceType:transport,action:"GetTransportInfo",values:["CurrentTransportState":"PLAYING","CurrentTransportStatus":"OK","CurrentSpeed":"1"]),as:UTF8.self)
        XCTAssertLessThan(try XCTUnwrap(xml.range(of:"<CurrentTransportState>")) .lowerBound, try XCTUnwrap(xml.range(of:"<CurrentSpeed>")) .lowerBound)
    }
    func testSOAPRejectsArgumentsFromUnrelatedNamespaces() {
        let xml = "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\"><s:Body><u:Play xmlns:u=\"\(transport)\"><bad:InstanceID xmlns:bad=\"urn:unrelated\">0</bad:InstanceID></u:Play></s:Body></s:Envelope>"
        XCTAssertThrowsError(try UPnPXML.action(Data(xml.utf8)))
    }
}

extension UPnPTests {
    func testTransportRejectsUnsafeRequestsWithoutNetworkAccess() {
        let url = URL(string:"http://host/control")!
        for (method, headers) in [("POST\r\n", [:]), ("POST", ["SOAPAction":"Play\r\nInjected: yes"]), ("POST", ["Bad Header":"value"])] {
            XCTAssertThrowsError(try HTTPTransport.send(url:url,method:method,headers:headers,body:nil)) {
                XCTAssertEqual(($0 as? DLNAError)?.key, "Invalid HTTP request.")
            }
        }
    }
    func testDiscoveryRejectsUnsafeSearchTargetsBeforeOpeningSockets() {
        XCTAssertThrowsError(try SSDPDiscovery.locations(searchTargets:["target\r\nInjected: yes"])) {
            XCTAssertEqual(($0 as? DLNAError)?.key,"Invalid SSDP search targets.")
        }
    }
}

extension UPnPTests {
    func testRedirectedDescriptionsResolveServicesAgainstEffectiveURL() throws {
        let effectiveURL = URL(string:"http://host/upnp/device.xml")!
        let rendererXML = "<root><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>control</controlURL></service></serviceList></device></root>"
        let response = HTTPTransport.Response(data:Data(rendererXML.utf8),status:200,url:effectiveURL)
        let renderer = try RendererClient.description(response)
        XCTAssertEqual(renderer.avTransportURL,"http://host/upnp/control")
        XCTAssertEqual(renderer.location,effectiveURL.absoluteString)
        let serverXML = "<root><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType><controlURL>control</controlURL></service></serviceList></device></root>"
        let server = try DLNAClient.description(HTTPTransport.Response(data:Data(serverXML.utf8),status:200,url:effectiveURL))
        XCTAssertEqual(server.controlURL,"http://host/upnp/control")
        XCTAssertEqual(server.location,effectiveURL.absoluteString)
    }
}
