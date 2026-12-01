import XCTest
import DLNACore
@testable import DLNAService

final class DLNAServiceTests: XCTestCase {
    func request(_ method: String = "POST", _ path: String = "/session", headers: [String:String] = [:], body: Data = Data()) -> Request { Request(method: method, path: path, headers: headers, body: body) }
    func folderFixture() throws -> URL {
        let pointer = try XCTUnwrap(realpath(FileManager.default.temporaryDirectory.path, nil))
        defer { free(pointer) }
        let directory = URL(fileURLWithPath: String(cString: pointer)).appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        return directory
    }
    func folderRequest(_ router: ServiceRouter, path: String, authenticated: Bool = true, peer: String = "127.0.0.1") throws -> Response {
        let body = try JSONSerialization.data(withJSONObject: ["action":"share-folder", "path":path])
        return router.route(request(headers: authenticated ? ["authorization":"Bearer \(router.token)"] : [:], body: body), peer: peer)
    }
    func testSelectedFolderSharesOnlyImmediateRegularMediaInNaturalOrder() throws {
        let directory = try folderFixture()
        for name in ["Episode 10.MP4", "Episode 2.mp4", "notes.txt", "cover.jpg", "._Episode 2.mp4"] {
            try Data(name.utf8).write(to: directory.appendingPathComponent(name))
        }
        let child = directory.appendingPathComponent("nested.mp4")
        try FileManager.default.createDirectory(at: child, withIntermediateDirectories: false)
        try Data("nested".utf8).write(to: child.appendingPathComponent("hidden.mp4"))
        try FileManager.default.createSymbolicLink(at: directory.appendingPathComponent("link.mp4"), withDestinationURL: directory.appendingPathComponent("Episode 2.mp4"))
        let router = ServiceRouter(config:["server":true], port:1234, emit:{_ in}, mediaAddress:{_ in "192.0.2.1"})
        let response = try folderRequest(router, path: directory.path)
        XCTAssertEqual(response.status, 200)
        let value = try XCTUnwrap(JSONSerialization.jsonObject(with: response.body) as? [String:Any])
        XCTAssertEqual(value["title"] as? String, directory.lastPathComponent)
        let items = try XCTUnwrap(value["items"] as? [[String:Any]])
        XCTAssertEqual(items.compactMap { $0["title"] as? String }, ["Episode 2.mp4", "Episode 10.MP4"])
        XCTAssertEqual(router.updateID, 1)
        XCTAssertFalse(String(decoding:response.body, as:UTF8.self).contains(directory.path))
        let shared = try XCTUnwrap(router.shares.first)
        let stream = router.route(request("GET", shared.path), peer:"192.0.2.1")
        XCTAssertEqual(stream.status, 200)
        if let descriptor = stream.file?.0 { Darwin.close(descriptor) }
        XCTAssertTrue(stream.streamIsAuthorized?() ?? false)
        router.shares.removeAll()
        XCTAssertFalse(stream.streamIsAuthorized?() ?? true)
    }
    func testSelectedFolderIsAtomicAtCapacityAndWhenEmpty() throws {
        let directory = try folderFixture()
        let router = ServiceRouter(config:["server":true], port:1234, emit:{_ in}, mediaAddress:{_ in "192.0.2.1"})
        let empty = try folderRequest(router, path:directory.path)
        XCTAssertEqual((try JSONSerialization.jsonObject(with:empty.body) as? [String:Any])?["errorCode"] as? String, "share_folder_empty")
        XCTAssertTrue(router.shares.isEmpty); XCTAssertEqual(router.updateID, 0)
        let file = directory.appendingPathComponent("movie.mp4")
        try Data("movie".utf8).write(to:file)
        let item = try SharedMedia(path:file.path, host:"192.0.2.1")
        router.shares = Array(repeating:item, count:255)
        try Data("other".utf8).write(to:directory.appendingPathComponent("other.mp3"))
        let overflow = try folderRequest(router, path:directory.path)
        XCTAssertEqual((try JSONSerialization.jsonObject(with:overflow.body) as? [String:Any])?["errorCode"] as? String, "share_limit_reached")
        XCTAssertEqual(router.shares.count, 255); XCTAssertEqual(router.updateID, 0)
        try FileManager.default.removeItem(at:directory.appendingPathComponent("other.mp3"))
        XCTAssertEqual(try folderRequest(router, path:directory.path).status, 200)
        XCTAssertEqual(router.shares.count, 256); XCTAssertEqual(router.updateID, 1)
    }
    func testSelectedFolderRejectsSymlinkAncestorsAndRequiresAuthentication() throws {
        let directory = try folderFixture()
        let actual = directory.appendingPathComponent("actual")
        try FileManager.default.createDirectory(at:actual, withIntermediateDirectories:false)
        try Data("movie".utf8).write(to:actual.appendingPathComponent("movie.mp4"))
        let alias = directory.appendingPathComponent("alias")
        try FileManager.default.createSymbolicLink(at:alias, withDestinationURL:actual)
        let router = ServiceRouter(config:["server":true], port:1234, emit:{_ in}, mediaAddress:{_ in "192.0.2.1"})
        for path in [alias.path, alias.appendingPathComponent("../actual").path, actual.appendingPathComponent("movie.mp4").path] {
            let response = try folderRequest(router, path:path)
            XCTAssertEqual((try JSONSerialization.jsonObject(with:response.body) as? [String:Any])?["errorCode"] as? String, "share_folder_failed")
            XCTAssertFalse(String(decoding:response.body, as:UTF8.self).contains(directory.path))
        }
        XCTAssertEqual(try folderRequest(router, path:actual.path, authenticated:false).status, 401)
        XCTAssertEqual(try folderRequest(router, path:actual.path, peer:"192.0.2.1").status, 401)
        XCTAssertTrue(router.shares.isEmpty); XCTAssertEqual(router.updateID, 0)
    }
    func testHTTPFramingRejectsSmugglingAndOversize() throws {
        XCTAssertNil(try Request.parse(Data("POST / HTTP/1.1\r\nContent-Length: 4\r\n\r\nab".utf8)))
        XCTAssertEqual(try Request.parse(Data("POST / HTTP/1.1\r\nContent-Length: 2\r\n\r\nab".utf8))?.body, Data("ab".utf8))
        for raw in ["GET / HTTP/1.1\r\nContent-Length: 0\r\nContent-Length: 1\r\n\r\n", "POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n", "POST / HTTP/1.1\r\nContent-Length: -1\r\n\r\n", "POST / HTTP/1.1\r\nContent-Length: 1048577\r\n\r\n"] { XCTAssertThrowsError(try Request.parse(Data(raw.utf8))) }
    }
    func testSupervisionAndRolesDefaultToOff() throws {
        let router = ServiceRouter(config: [:],port:1234,emit:{_ in})
        XCTAssertFalse(router.server); XCTAssertFalse(router.renderer)
        XCTAssertFalse(router.shouldStop(parentAlive:true,now:router.lastAdmin.addingTimeInterval(89)))
        XCTAssertTrue(router.shouldStop(parentAlive:true,now:router.lastAdmin.addingTimeInterval(91)))
        XCTAssertTrue(router.shouldStop(parentAlive:false))
        XCTAssertThrowsError(try DLNAServiceHost.run(config:[:],emit:{_ in}))
        router.stop(); XCTAssertTrue(router.shouldStop(parentAlive:true))
    }
    func testAbsoluteReadDeadlineAndReservedLoopbackCapacity() {
        let start: UInt64 = 10_000_000_000
        let budget = RequestReadBudget(start:start,seconds:5)
        XCTAssertEqual(budget.remainingMilliseconds(now:start),5000)
        XCTAssertEqual(budget.remainingMilliseconds(now:start + 4_999_000_000),1)
        XCTAssertEqual(budget.remainingMilliseconds(now:start + 5_000_000_000),0)
        XCTAssertEqual(budget.remainingMilliseconds(now:start + 6_000_000_000),0)
        let capacity = ConnectionAdmission()
        let lan = (0..<16).compactMap { _ in capacity.acquire(peer:"192.0.2.1") }
        XCTAssertEqual(lan.count,16); XCTAssertNil(capacity.acquire(peer:"192.0.2.2"))
        // Eight pending SOAP commands and eight readers still leave all four admin slots.
        let local = (0..<4).compactMap { _ in capacity.acquire(peer:"127.0.0.1") }
        XCTAssertEqual(local.count,4); XCTAssertNil(capacity.acquire(peer:"127.0.0.1"))
        local.forEach { capacity.release($0) }
        XCTAssertNotNil(capacity.acquire(peer:"127.0.0.1"))
        lan.forEach { capacity.release($0) }
        XCTAssertNotNil(capacity.acquire(peer:"192.0.2.1"))
    }
    func testBrowseUsesRequestInterfaceWithoutMutatingSharedHost() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
        try Data("media".utf8).write(to:file); defer { try? FileManager.default.removeItem(at:file) }
        let item = try SharedMedia(path:file.path,host:"198.51.100.1")
        let router = ServiceRouter(config:["server":true],port:1234,emit:{_ in}); router.shares = [item]
        func browse(host: String,flag: String,id: String) -> String {
            let action = SOAPAction(serviceType:"urn:schemas-upnp-org:service:ContentDirectory:1",name:"Browse",arguments:["ObjectID":id,"BrowseFlag":flag,"StartingIndex":"0","RequestedCount":"0","Filter":"*","SortCriteria":""])
            let response = router.route(request("POST","/upnp/server/ContentDirectory/control",body:UPnPXML.request(action)),peer:"192.0.2.9",localAddress:host)
            XCTAssertEqual(response.status,200)
            return String(data:response.body,encoding:.utf8)!
        }
        XCTAssertTrue(browse(host:"192.0.2.1",flag:"BrowseDirectChildren",id:"0").contains("http://192.0.2.1:1234/media/"))
        XCTAssertTrue(browse(host:"203.0.113.1",flag:"BrowseMetadata",id:item.id).contains("http://203.0.113.1:1234/media/"))
        XCTAssertEqual(item.host,"198.51.100.1")
        XCTAssertTrue(item.url(port:1234,host:"192.0.2.1").contains("192.0.2.1"))
        XCTAssertTrue(item.url(port:1234).contains("198.51.100.1"))
    }
    func testGENARejectsAdmissionWhenInitialEventCannotBeQueued() {
        var jobs: [() -> Void] = []
        let events = EventSubscriptions(capacity:2,schedule:{ jobs.append($0) })
        let path = "/upnp/renderer/AVTransport/event"
        let subscription = request("SUBSCRIBE",path,headers:["nt":"upnp:event","callback":"<http://192.0.2.1/event>"])
        let first = events.handle(subscription,peer:"192.0.2.1",initial:Data(),path:path)
        let second = events.handle(subscription,peer:"192.0.2.1",initial:Data(),path:path)
        XCTAssertEqual(first.status,200); XCTAssertEqual(second.status,200)
        XCTAssertEqual(jobs.count,2); XCTAssertEqual(events.subscriptions.count,2)
        XCTAssertEqual(events.handle(subscription,peer:"192.0.2.1",initial:Data(),path:path).status,503)
        XCTAssertEqual(events.subscriptions.count,2)
        events.notify(service:"AVTransport",body:Data())
        XCTAssertTrue(events.subscriptions.values.allSatisfy { $0.sequence == 1 })
        // Revocation makes queued jobs discard their callbacks before any network request.
        events.clear(); jobs.forEach { $0() }; jobs.removeAll()
        XCTAssertEqual(events.handle(subscription,peer:"192.0.2.1",initial:Data(),path:path).status,200)
        events.clear(); jobs.forEach { $0() }; jobs.removeAll()
    }
    func testRanges() throws {
        XCTAssertEqual(try ByteRange.parse("bytes=1-3", size: 10), ByteRange(start: 1,end: 3))
        XCTAssertEqual(try ByteRange.parse("bytes=-3", size: 10), ByteRange(start: 7,end: 9))
        XCTAssertEqual(try ByteRange.parse("bytes=8-", size: 10), ByteRange(start: 8,end: 9))
        XCTAssertEqual(try ByteRange.parse("bytes=8-99", size: 10), ByteRange(start: 8,end: 9))
        for raw in ["bytes=10-", "bytes=3-2", "bytes=0-1,3-4", "bytes=-0", "items=0-3"] { XCTAssertThrowsError(try ByteRange.parse(raw,size: 10)) }
    }
    func testAdminRequiresLoopbackAndTokenAndSupportsForm() throws {
        let router = ServiceRouter(config: ["server":true],port: 1234,emit: {_ in})
        let data = try JSONSerialization.data(withJSONObject: ["action":"status"])
        XCTAssertEqual(router.route(request(body: data),peer:"127.0.0.1").status,401)
        let headers = ["authorization":"Bearer \(router.token)"]
        XCTAssertEqual(router.route(request(headers: headers,body: data),peer:"192.0.2.2").status,401)
        let response = router.route(request(headers: headers,body: data),peer:"127.0.0.1")
        XCTAssertEqual(response.status,200)
        XCTAssertFalse(String(data: response.body,encoding:.utf8)!.contains(router.token))
        let form = Data("request=%7B%22action%22%3A%22heartbeat%22%7D".utf8)
        XCTAssertEqual(router.route(request(headers: headers.merging(["content-type":"application/x-www-form-urlencoded"],uniquingKeysWith: {$1}),body:form),peer:"127.0.0.1").status,200)
    }
    func testCapabilitiesDoNotRevealOrAcceptFilesystemPaths() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir,withIntermediateDirectories: true); defer { try? FileManager.default.removeItem(at:dir) }
        let file = dir.appendingPathComponent("movie.mp4"); try Data("0123456789".utf8).write(to:file)
        let item = try SharedMedia(path:file.path,host:"192.0.2.1")
        let router = ServiceRouter(config:["server":true],port:1234,emit:{_ in}); router.shares = [item]
        let status = try JSONSerialization.data(withJSONObject:router.status())
        XCTAssertFalse(String(data:status,encoding:.utf8)!.contains(dir.path))
        XCTAssertEqual(router.route(request("GET",file.path),peer:"192.0.2.2").status,404)
        XCTAssertEqual(router.route(request("GET","/media/wrong/movie.mp4"),peer:"192.0.2.2").status,404)
        let result = router.route(request("HEAD",item.path,headers:["range":"bytes=2-4"]),peer:"192.0.2.2")
        XCTAssertEqual(result.status,206); XCTAssertEqual(result.file?.1,2); XCTAssertEqual(result.file?.2,3)
        if let fd = result.file?.0 { Darwin.close(fd) }
        let link = dir.appendingPathComponent("link.mp4"); try FileManager.default.createSymbolicLink(at:link,withDestinationURL:file)
        XCTAssertThrowsError(try SharedMedia(path:link.path,host:"192.0.2.1"))
        XCTAssertTrue(result.streamIsAuthorized?() ?? false)
        router.shares.removeAll(); XCTAssertFalse(result.streamIsAuthorized?() ?? true)
        router.stop(); XCTAssertTrue(router.shares.isEmpty)
        XCTAssertEqual(router.route(request("GET",item.path),peer:"192.0.2.2").status,503)
    }
    func testGENARequiresExactPeerAndValidSubscriptionLifecycle() {
        XCTAssertNotNil(EventSubscriptions.callback("<http://192.0.2.1:123/event>",peer:"192.0.2.1"))
        for raw in ["<http://example.org/event>","<http://192.0.2.2/event>","<https://192.0.2.1/event>","<http://user@192.0.2.1/event>","<http://192.0.2.1/a> <http://192.0.2.1/b>"] { XCTAssertNil(EventSubscriptions.callback(raw,peer:"192.0.2.1")) }
        let events = EventSubscriptions()
        XCTAssertEqual(events.handle(request("SUBSCRIBE",headers:["sid":"uuid:unknown"]),peer:"192.0.2.1",initial:Data(),path:"/event").status,412)
        let sid = "uuid:test"
        events.subscriptions[sid] = .init(sid:sid,peer:"192.0.2.1",path:"/event",callback:URL(string:"http://192.0.2.1/event")!,expiry:Date().addingTimeInterval(60),sequence:0)
        XCTAssertEqual(events.handle(request("SUBSCRIBE",headers:["sid":sid]),peer:"192.0.2.2",initial:Data(),path:"/event").status,412)
        XCTAssertEqual(events.handle(request("SUBSCRIBE",headers:["sid":sid]),peer:"192.0.2.1",initial:Data(),path:"/event").status,200)
        XCTAssertEqual(events.handle(request("UNSUBSCRIBE",headers:["sid":sid]),peer:"192.0.2.1",initial:Data(),path:"/event").status,200)
        XCTAssertTrue(events.subscriptions.isEmpty)
    }
    func testSOAPBrowseAndRendererStateAndFaults() throws {
        let router = ServiceRouter(config:["server":true,"renderer":true],port:1234,emit:{_ in})
        func soap(_ service: String,_ name: String,_ args: [String:String]) -> Response {
            let type = "urn:schemas-upnp-org:service:\(service):1"
            let body = UPnPXML.request(SOAPAction(serviceType:type,name:name,arguments:args))
            return router.route(request("POST","/upnp/\(service == "ContentDirectory" ? "server" : "renderer")/\(service)/control",body:body),peer:"192.0.2.1")
        }
        XCTAssertEqual(soap("ContentDirectory","Browse",["ObjectID":"0","BrowseFlag":"BrowseDirectChildren","StartingIndex":"0","RequestedCount":"0","Filter":"*","SortCriteria":""]).status,200)
        XCTAssertEqual(soap("ContentDirectory","Browse",["ObjectID":"missing","BrowseFlag":"BrowseMetadata","StartingIndex":"0","RequestedCount":"0","Filter":"*"]).status,500)
        XCTAssertTrue(router.applyState(["transportState":"PLAYING","volume":37,"position":125.0]))
        XCTAssertFalse(router.applyState(["volume":101])); XCTAssertEqual(router.state["volume"] as? Int,37)
        let info = soap("AVTransport","GetTransportInfo",["InstanceID":"0"])
        XCTAssertTrue(String(data:info.body,encoding:.utf8)!.contains("PLAYING"))
        XCTAssertEqual(soap("RenderingControl","SetVolume",["InstanceID":"0","Channel":"Master","DesiredVolume":"999"]).status,500)
        XCTAssertEqual(soap("AVTransport","Play",["InstanceID":"1","Speed":"1"]).status,500)
        XCTAssertEqual(soap("AVTransport","Unsupported",["InstanceID":"0"]).status,500)
    }
    func testRendererAcknowledgmentControlsSuccess() throws {
        var router: ServiceRouter!
        router = ServiceRouter(config:["renderer":true],port:1234,emit: { event in
            guard let id = event["id"] as? String else { return }
            DispatchQueue.global().async {
                let body = try! JSONSerialization.data(withJSONObject:["action":"command-result","id":id,"ok":true,"state":["transportState":"PLAYING"]])
                _ = router.route(self.request(headers:["authorization":"Bearer \(router.token)"],body:body),peer:"127.0.0.1")
            }
        })
        let body = UPnPXML.request(SOAPAction(serviceType:"urn:schemas-upnp-org:service:AVTransport:1",name:"Play",arguments:["InstanceID":"0","Speed":"1"]))
        let result = router.route(request("POST","/upnp/renderer/AVTransport/control",body:body),peer:"192.0.2.1")
        XCTAssertEqual(result.status,200); XCTAssertEqual(router.state["transportState"] as? String,"PLAYING")
    }
}
