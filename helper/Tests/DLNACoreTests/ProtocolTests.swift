import XCTest
@testable import DLNACore

final class ProtocolTests: XCTestCase {
    let location = URL(string: "http://192.168.1.8:8200/rootDesc.xml")!

    func testDeviceFindsContentDirectoryAndResolvesRelativeControlURL() throws {
        let xml = """
        <root xmlns="urn:schemas-upnp-org:device-1-0"><URLBase>http://192.168.1.8:8200/base/</URLBase>
        <device><friendlyName>客厅 &amp; NAS</friendlyName><UDN>uuid:abc</UDN><serviceList>
        <service><serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType><controlURL>/wrong</controlURL></service>
        <service><serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType><controlURL>ctl/ContentDir</controlURL></service>
        </serviceList></device></root>
        """
        let server = try ProtocolParser.device(Data(xml.utf8), location: location)
        XCTAssertEqual(server.name, "客厅 & NAS")
        XCTAssertEqual(server.id, "uuid:abc")
        XCTAssertEqual(server.controlURL, "http://192.168.1.8:8200/base/ctl/ContentDir")
        XCTAssertEqual(server.serviceType, "urn:schemas-upnp-org:service:ContentDirectory:1")
    }

    func testEscapedDIDLSelectsMovieInsteadOfArtworkAndDecodesTitlesOnce() throws {
        let didl = """
        <DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">
        <container id="64" parentID="0" childCount="2"><dc:title>电影</dc:title></container>
        <item id="65" parentID="64"><dc:title>山 &amp; 海 &amp;amp; 风</dc:title><upnp:class>object.item.videoItem.movie</upnp:class>
        <res protocolInfo="http-get:*:image/jpeg:*">/cover.jpg</res>
        <res protocolInfo="http-get:*:video/x-matroska:*" duration="01:30:00.000" size="12345">/MediaItems/65.mkv?a=1&amp;b=2</res></item>
        </DIDL-Lite>
        """
        let response = "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\"><s:Body><u:BrowseResponse xmlns:u=\"urn:schemas-upnp-org:service:ContentDirectory:1\"><Result>\(escapeXML(didl))</Result><NumberReturned>2</NumberReturned><TotalMatches>101</TotalMatches></u:BrowseResponse></s:Body></s:Envelope>"
        let page = try ProtocolParser.browse(Data(response.utf8), baseURL: location, start: 0)
        XCTAssertEqual(page.totalMatches, 101)
        XCTAssertEqual(page.numberReturned, 2)
        XCTAssertTrue(page.entries[0].isContainer)
        XCTAssertEqual(page.entries[1].title, "山 & 海 &amp; 风")
        XCTAssertEqual(page.entries[1].url, "http://192.168.1.8:8200/MediaItems/65.mkv?a=1&b=2")
        XCTAssertEqual(page.entries[1].duration, "01:30:00.000")
    }

    func testSOAPFaultReportsUPnPDescription() {
        let fault = "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\"><s:Body><s:Fault><detail><UPnPError><errorCode>701</errorCode><errorDescription>No Such Object</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>"
        XCTAssertThrowsError(try ProtocolParser.browse(Data(fault.utf8), baseURL: location, start: 0)) {
            XCTAssertTrue($0.localizedDescription.contains("No Such Object"))
        }
    }

    func testRejectsMalformedXMLAndExternalEntities() {
        for xml in ["<root><device>", "<!DOCTYPE root [<!ENTITY secret SYSTEM 'file:///etc/passwd'>]><root>&secret;</root>"] {
            XCTAssertThrowsError(try ProtocolParser.device(Data(xml.utf8), location: location))
        }
    }

    func testURLNormalizationAndSchemeValidation() throws {
        XCTAssertEqual(try serverLocation("192.168.1.8:8200").absoluteString, "http://192.168.1.8:8200/rootDesc.xml")
        XCTAssertEqual(try serverLocation("http://nas:8200/custom.xml").absoluteString, "http://nas:8200/custom.xml")
        for value in ["file:///etc/passwd", "javascript:alert(1)", "http://user:" + "pass@nas/rootDesc.xml", ""] {
            XCTAssertThrowsError(try serverLocation(value))
        }
    }

    func testSSDPCaseInsensitiveHeadersAndDeduplicationIdentity() throws {
        let response = "HTTP/1.1 200 OK\r\nlocation: http://192.168.1.8:8200/rootDesc.xml\r\nUSN: uuid:abc::urn:schemas-upnp-org:device:MediaServer:1\r\n\r\n"
        XCTAssertEqual(SSDPDiscovery.location(in: response)?.absoluteString, location.absoluteString)
        XCTAssertNil(SSDPDiscovery.location(in: "NOTIFY * HTTP/1.1\r\nLOCATION: http://nas/rootDesc.xml\r\n"))
        XCTAssertNil(SSDPDiscovery.location(in: "HTTP/1.1 200 OK\r\nLOCATION: file:///etc/passwd\r\n"))
    }

    func testBrowseRequestEscapesObjectID() {
        let request = browseEnvelope(objectID: "a<&\"", start: 100, count: 100, serviceType: "urn:schemas-upnp-org:service:ContentDirectory:1")
        XCTAssertTrue(request.contains("<ObjectID>a&lt;&amp;&quot;</ObjectID>"))
        XCTAssertTrue(request.contains("<StartingIndex>100</StartingIndex>"))
        XCTAssertTrue(request.contains("<BrowseFlag>BrowseDirectChildren</BrowseFlag>"))
    }
}

extension ProtocolTests {
    func testEmptyAndNonHTTPResourcesCannotBecomePlayable() throws {
        let didl = """
        <DIDL-Lite xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"><item id="a"><upnp:class>object.item.videoItem</upnp:class><res protocolInfo="http-get:*:video/mp4:*"></res><res protocolInfo="http-get:*:video/mp4:*">file:///tmp/movie.mp4</res></item></DIDL-Lite>
        """
        let xml = "<BrowseResponse><Result>\(escapeXML(didl))</Result><NumberReturned>1</NumberReturned><TotalMatches>1</TotalMatches></BrowseResponse>"
        let page = try ProtocolParser.browse(Data(xml.utf8), baseURL: location, start: 0)
        XCTAssertNil(page.entries[0].url)
    }

    func testCDATAAndEmptyResultPagination() throws {
        let xml = "<BrowseResponse><Result><![CDATA[<DIDL-Lite><container id=\"7\"><title>电影 🎬</title></container></DIDL-Lite>]]></Result><NumberReturned>1</NumberReturned><TotalMatches>201</TotalMatches></BrowseResponse>"
        let page = try ProtocolParser.browse(Data(xml.utf8), baseURL: location, start: 100)
        XCTAssertEqual(page.start, 100)
        XCTAssertEqual(page.entries[0].title, "电影 🎬")
        let empty = "<BrowseResponse><Result></Result><NumberReturned>0</NumberReturned><TotalMatches>0</TotalMatches></BrowseResponse>"
        XCTAssertEqual(try ProtocolParser.browse(Data(empty.utf8), baseURL: location, start: 0).entries.count, 0)
    }
}

extension ProtocolTests {
    func testStructuredHelperErrorKeepsTemplateAndUntrustedParametersSeparate() throws {
        let error = DLNAError("DLNA error {code}: {detail}", ["code": "701", "detail": "No Such Object `{code}`"])
        XCTAssertEqual(error.localizedDescription, "DLNA error 701: No Such Object `{code}`")
        let data = try JSONEncoder().encode(HelperIssue(error, host: "nas.local"))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(json["errorCode"] as? String, "DLNA error {code}: {detail}")
        XCTAssertEqual((json["errorParams"] as? [String: String])?["code"], "701")
        XCTAssertEqual(json["host"] as? String, "nas.local")
    }

    func testFallbackTitleIsDistinguishedFromServerProvidedUntitled() throws {
        let xml = "<BrowseResponse><Result>&lt;DIDL-Lite&gt;&lt;item id=\"0\"&gt;&lt;title&gt;Untitled&lt;/title&gt;&lt;/item&gt;&lt;item id=\"1\"/&gt;&lt;/DIDL-Lite&gt;</Result><NumberReturned>2</NumberReturned><TotalMatches>2</TotalMatches></BrowseResponse>"
        let page = try ProtocolParser.browse(Data(xml.utf8), baseURL: location, start: 0)
        XCTAssertFalse(page.entries[0].titleIsFallback)
        XCTAssertTrue(page.entries[1].titleIsFallback)
    }
}
