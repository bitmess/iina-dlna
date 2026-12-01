import Foundation
import DLNACore

/// All mutable session state is protected by lock. Command waits release it so admin acknowledgments can arrive.
final class ServiceRouter {
    let lock = NSRecursiveLock()
    let server: Bool
    let renderer: Bool
    let name: String
    let token = randomID()
    let serverID = "uuid:" + UUID().uuidString.lowercased()
    let rendererID = "uuid:" + UUID().uuidString.lowercased()
    let port: UInt16
    let mediaAddress: (String?) -> String?
    let emit: ([String: Any]) -> Void
    var running = true
    var lastAdmin = Date()
    var shares: [SharedMedia] = []
    var updateID: UInt32 = 0
    var state: [String: Any] = ["transportState":"NO_MEDIA_PRESENT","url":"","title":"","metadata":"","position":0.0,"duration":0.0,"volume":100,"muted":false,"playMode":"NORMAL"]
    var pending: [String: PendingCommand] = [:]
    let events = EventSubscriptions()
    init(config: [String: Any], port: UInt16, emit: @escaping ([String: Any]) -> Void, mediaAddress: @escaping (String?) -> String? = sourceIPv4) {
        server = config["server"] as? Bool ?? false; renderer = config["renderer"] as? Bool ?? false
        let raw = config["name"] as? String ?? "IINA DLNA"
        name = String(raw.filter { !$0.isNewline && ($0.asciiValue ?? 32) >= 32 }.prefix(80)).trimmingCharacters(in: .whitespaces).isEmpty ? "IINA DLNA" : String(raw.filter { !$0.isNewline && ($0.asciiValue ?? 32) >= 32 }.prefix(80))
        self.port = port; self.emit = emit; self.mediaAddress = mediaAddress
    }
    func status() -> [String: Any] { ["running":running,"server":server && running,"renderer":renderer && running,"name":name,"port":port,"shares":shares.map { $0.publicValue(port: port) }] }
    func shouldStop(parentAlive: Bool, now: Date = Date(), lease: TimeInterval = 90) -> Bool { !running || !parentAlive || now.timeIntervalSince(lastAdmin) > lease }
    func stop() { lock.lock(); defer { lock.unlock() }; running = false; shares.removeAll(); state["transportState"] = "NO_MEDIA_PRESENT"; for command in pending.values { command.ok = false; command.semaphore.signal() }; pending.removeAll(); events.clear() }
    func route(_ request: Request, peer: String, localAddress: String? = nil) -> Response {
        lock.lock(); defer { lock.unlock() }
        if request.path == "/session" { return admin(request, peer: peer) }
        guard running else { return Response(status: 503) }
        if request.path == "/description.xml", request.method == "GET" || request.method == "HEAD" { return .xml(UPnPDeviceXML.description(name: name, serverID: serverID, rendererID: rendererID, enableServer: server, enableRenderer: renderer)) }
        if let item = shares.first(where: { $0.path == request.path }) {
            var response = item.response(request); let id = item.id
            response.streamIsAuthorized = { [weak self] in
                guard let self = self else { return false }
                self.lock.lock(); defer { self.lock.unlock() }
                return self.running && self.shares.contains { $0.id == id }
            }
            return response
        }
        let components = request.path.split(separator: "/").map(String.init)
        guard components.count == 4, components[0] == "upnp", (components[1] == "server" && server || components[1] == "renderer" && renderer) else { return Response(status: 404) }
        let service = components[2]
        guard (components[1] == "server" ? ["ContentDirectory","ConnectionManager"] : ["AVTransport","RenderingControl","ConnectionManager"]).contains(service) else { return Response(status: 404) }
        switch components[3] {
        case "scpd.xml": guard request.method == "GET" || request.method == "HEAD", let data = UPnPDeviceXML.scpd(service: service) else { return Response(status: 405) }; return .xml(data)
        case "event": return events.handle(request, peer: peer, initial: eventBody(service: service, role: components[1]), path: request.path)
        case "control":
            guard request.method == "POST" else { return Response(status: 405) }
            do {
                let action = try UPnPXML.action(request.body)
                let expected = "urn:schemas-upnp-org:service:\(service):1"
                guard action.serviceType == expected, request.headers["soapaction"].map({ $0.trimmingCharacters(in: CharacterSet(charactersIn: "\"")) == "\(expected)#\(action.name)" }) ?? true else { return fault(401,"Invalid Action") }
                return soap(service: service, role: components[1], action: action, peer: peer, localAddress: localAddress)
            } catch { return fault(402,"Invalid Args") }
        default: return Response(status: 404)
        }
    }
    func admin(_ request: Request, peer: String) -> Response {
        guard peer.hasPrefix("127."), request.headers["authorization"] == "Bearer \(token)" else { return Response(status: 401) }
        guard request.method == "POST" else { return Response(status: 405) }
        var body = request.body
        if request.headers["content-type"]?.lowercased().contains("application/x-www-form-urlencoded") == true, let encoded = String(data: body, encoding: .utf8) {
            let pairs = encoded.split(separator: "&").map { $0.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false) }
            guard let value = pairs.first(where: { $0.count == 2 && $0[0] == "request" })?[1], let decoded = String(value).replacingOccurrences(of: "+", with: " ").removingPercentEncoding else { return Response(status: 400) }
            body = Data(decoded.utf8)
        }
        guard let value = try? JSONSerialization.jsonObject(with: body) as? [String: Any], let action = value["action"] as? String else { return Response(status: 400) }
        lastAdmin = Date()
        switch action {
        case "status": return .json(status())
        case "heartbeat": return .json(["ok":true])
        case "stop": stop(); return .json(["ok":true])
        case "share":
            guard server, running, shares.count < 256, let path = value["path"] as? String, let host = mediaAddress(value["target"] as? String), let share = try? SharedMedia(path: path, host: host) else { return .json(["error":"Unable to share selected media","errorCode":"share_failed"]) }
            shares.append(share); updateID &+= 1; notify("ContentDirectory"); return .json(share.publicValue(port: port))
        case "share-folder":
            guard server, running, let path = value["path"] as? String, let host = mediaAddress(value["target"] as? String) else {
                return .json(["error":"Unable to share selected folder", "errorCode":"share_folder_failed"])
            }
            do {
                let folder = try SharedMedia.selectedFolder(path: path, host: host, capacity: 256 - shares.count)
                shares.append(contentsOf: folder.items); updateID &+= 1; notify("ContentDirectory")
                return .json(["title":folder.title, "items":folder.items.map { $0.publicValue(port: port) }])
            } catch SharedMedia.FolderError.empty {
                return .json(["error":"Selected folder contains no supported media", "errorCode":"share_folder_empty"])
            } catch SharedMedia.FolderError.capacity {
                return .json(["error":"Sharing this folder would exceed the 256 item session limit", "errorCode":"share_limit_reached"])
            } catch {
                return .json(["error":"Unable to share selected folder", "errorCode":"share_folder_failed"])
            }
        case "share-url":
            guard server, running, let id = value["id"] as? String, let item = shares.first(where: { $0.id == id }), let host = mediaAddress(value["target"] as? String) else { return .json(["error":"Unable to share selected media","errorCode":"share_failed"]) }
            return .json(item.publicValue(port: port, host: host))
        case "unshare": shares.removeAll { $0.id == value["id"] as? String }; updateID &+= 1; notify("ContentDirectory"); return .json(status())
        case "state":
            guard let snapshot = value["state"] as? [String: Any], applyState(snapshot) else { return Response(status: 400) }; notify("AVTransport"); notify("RenderingControl"); return .json(["ok":true])
        case "command-result":
            guard let id = value["id"] as? String, let command = pending[id], let ok = value["ok"] as? Bool else { return Response(status: 400) }
            if let snapshot = value["state"] as? [String: Any], !applyState(snapshot) { return Response(status: 400) }
            command.ok = ok; command.semaphore.signal(); notify("AVTransport"); notify("RenderingControl"); return .json(["ok":true])
        default: return Response(status: 400)
        }
    }
    func applyState(_ snapshot: [String: Any]) -> Bool {
        var result = state
        for (key, value) in snapshot {
            switch key {
            case "transportState": guard let s = value as? String, ["NO_MEDIA_PRESENT","STOPPED","PLAYING","PAUSED_PLAYBACK","TRANSITIONING"].contains(s) else { return false }; result[key] = s
            case "playMode": guard let s = value as? String, ["NORMAL","REPEAT_ONE","REPEAT_ALL"].contains(s) else { return false }; result[key] = s
            case "url","title","metadata": guard let s = value as? String, s.utf8.count <= 262_144 else { return false }; result[key] = s
            case "position","duration": guard let n = value as? Double, n.isFinite, n >= 0 else { return false }; result[key] = n
            case "volume": guard let n = value as? Int, (0...100).contains(n) else { return false }; result[key] = n
            case "muted": guard let b = value as? Bool else { return false }; result[key] = b
            default: return false
            }
        }
        state = result; return true
    }
    func fault(_ code: Int, _ description: String) -> Response { .xml(UPnPXML.fault(code: code, description: description), status: 500) }
    func soap(service: String, role: String, action: SOAPAction, peer: String, localAddress: String? = nil) -> Response {
        var values: [String: String] = [:]; let args = action.arguments; let a = action.name
        func answer() -> Response { .xml(UPnPXML.response(serviceType: action.serviceType, action: a, values: values)) }
        if service == "ContentDirectory" {
            switch a {
            case "GetSearchCapabilities": values["SearchCaps"] = ""
            case "GetSortCapabilities": values["SortCaps"] = ""
            case "GetSystemUpdateID": values["Id"] = String(updateID)
            case "Browse":
                guard let id = args["ObjectID"], let flag = args["BrowseFlag"], ["BrowseMetadata","BrowseDirectChildren"].contains(flag), let start = UInt(args["StartingIndex"] ?? ""), let count = UInt(args["RequestedCount"] ?? ""), args["Filter"] != nil else { return fault(402,"Invalid Args") }
                guard (args["SortCriteria"] ?? "").isEmpty else { return fault(709,"Unsupported or invalid sort criteria") }
                let root = "<container id=\"0\" parentID=\"-1\" restricted=\"1\" childCount=\"\(shares.count)\"><dc:title>Shared Media</dc:title><upnp:class>object.container</upnp:class></container>"
                let resourceHost = localAddress ?? sourceIPv4(target: "http://\(peer)")
                var items: [String]
                if id == "0" { items = flag == "BrowseMetadata" ? [root] : shares.map { $0.didl(port: port, host: resourceHost) } }
                else if let item = shares.first(where: { $0.id == id }) { guard flag == "BrowseMetadata" else { return fault(710,"No such container") }; items = [item.didl(port: port, host: resourceHost)] }
                else { return fault(701,"No Such Object") }
                let total = items.count
                if flag != "BrowseMetadata" { items = Array(items.dropFirst(Int(min(start, UInt(total)))).prefix(count == 0 ? total : Int(min(count, UInt(total))))) }
                values = ["Result":"<DIDL-Lite xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\">\(items.joined())</DIDL-Lite>","NumberReturned":String(items.count),"TotalMatches":String(total),"UpdateID":String(updateID)]
            default: return fault(401,"Invalid Action")
            }
            return answer()
        }
        if service == "ConnectionManager" {
            let protocols = SharedMedia.protocolInfo
            switch a {
            case "GetProtocolInfo": values = ["Source":role == "server" ? protocols : "", "Sink":role == "renderer" ? "http-get:*:*:*" : ""]
            case "GetCurrentConnectionIDs": values["ConnectionIDs"] = "0"
            case "GetCurrentConnectionInfo": guard args["ConnectionID"] == "0" else { return fault(706,"Invalid connection reference") }; values = ["RcsID":role == "renderer" ? "0" : "-1","AVTransportID":role == "renderer" ? "0" : "-1","ProtocolInfo":"","PeerConnectionManager":"","PeerConnectionID":"-1","Direction":role == "server" ? "Output" : "Input","Status":"OK"]
            default: return fault(401,"Invalid Action")
            }
            return answer()
        }
        guard args["InstanceID"] == "0" else { return fault(718,"Invalid InstanceID") }
        if service == "RenderingControl" {
            if a == "ListPresets" { values["CurrentPresetNameList"] = "FactoryDefaults"; return answer() }
            guard args["Channel"] == "Master" else { return fault(402,"Invalid Args") }
            switch a {
            case "GetVolume": values["CurrentVolume"] = String(state["volume"] as? Int ?? 100)
            case "GetMute": values["CurrentMute"] = (state["muted"] as? Bool ?? false) ? "1" : "0"
            case "SetVolume": guard let n = Int(args["DesiredVolume"] ?? ""), (0...100).contains(n) else { return fault(402,"Invalid Args") }; return command(action, command: "setVolume", arguments: ["volume":n])
            case "SetMute": guard let s = args["DesiredMute"], ["0","1","true","false"].contains(s) else { return fault(402,"Invalid Args") }; return command(action, command: "setMute", arguments: ["muted":s == "1" || s == "true"])
            default: return fault(401,"Invalid Action")
            }
            return answer()
        }
        switch a {
        case "GetTransportInfo": values = ["CurrentTransportState":state["transportState"] as? String ?? "NO_MEDIA_PRESENT","CurrentTransportStatus":"OK","CurrentSpeed":"1"]
        case "GetPositionInfo": values = ["Track":(state["url"] as? String ?? "").isEmpty ? "0" : "1","TrackDuration":duration(state["duration"]),"TrackMetaData":state["metadata"] as? String ?? "","TrackURI":state["url"] as? String ?? "","RelTime":duration(state["position"]),"AbsTime":duration(state["position"]),"RelCount":"2147483647","AbsCount":"2147483647"]
        case "GetMediaInfo": values = ["NrTracks":(state["url"] as? String ?? "").isEmpty ? "0" : "1","MediaDuration":duration(state["duration"]),"CurrentURI":state["url"] as? String ?? "","CurrentURIMetaData":state["metadata"] as? String ?? "","NextURI":"","NextURIMetaData":"","PlayMedium":"NETWORK","RecordMedium":"NOT_IMPLEMENTED","WriteStatus":"NOT_IMPLEMENTED"]
        case "GetDeviceCapabilities": values = ["PlayMedia":"NETWORK","RecMedia":"NOT_IMPLEMENTED","RecQualityModes":"NOT_IMPLEMENTED"]
        case "GetTransportSettings": values = ["PlayMode":state["playMode"] as? String ?? "NORMAL","RecQualityMode":"NOT_IMPLEMENTED"]
        case "SetAVTransportURI":
            guard let raw = args["CurrentURI"], let url = URL(string: raw), ["http","https"].contains(url.scheme?.lowercased() ?? ""), url.host != nil, url.user == nil, url.password == nil, raw.utf8.count <= 8192, let metadata = args["CurrentURIMetaData"], metadata.utf8.count <= 262_144 else { return fault(714,"Illegal MIME-type") }
            return command(action, command: "setURI", arguments: ["url":raw,"metadata":metadata,"title":"DLNA Receiver"])
        case "Play": guard args["Speed"] == "1" else { return fault(717,"Play speed not supported") }; return command(action, command: "play")
        case "Pause": return command(action, command: "pause")
        case "Stop": return command(action, command: "stop")
        case "Next": return command(action, command: "next")
        case "Previous": return command(action, command: "previous")
        case "Seek": guard args["Unit"] == "REL_TIME", let seconds = parseDuration(args["Target"] ?? "") else { return fault(710,"Seek mode not supported") }; return command(action, command: "seek", arguments: ["seconds":seconds])
        case "SetPlayMode": guard let mode = args["NewPlayMode"], ["NORMAL","REPEAT_ONE","REPEAT_ALL"].contains(mode) else { return fault(712,"Play mode not supported") }; return command(action, command: "setPlayMode", arguments: ["mode":mode])
        default: return fault(401,"Invalid Action")
        }
        return answer()
    }
    func command(_ action: SOAPAction, command: String, arguments: [String: Any] = [:]) -> Response {
        guard pending.count < 8 else { return fault(501,"Action Failed") }
        let id = randomID(); let waiter = PendingCommand(); pending[id] = waiter
        emit(["event":"rendererCommand","id":id,"command":command,"arguments":arguments])
        lock.unlock(); let result = waiter.semaphore.wait(timeout: .now() + 8); lock.lock()
        pending.removeValue(forKey: id)
        guard result == .success, waiter.ok else { return fault(501,"Action Failed") }
        return .xml(UPnPXML.response(serviceType: action.serviceType, action: action.name, values: [:]))
    }
    func eventBody(service: String, role: String? = nil) -> Data {
        let content: String
        if service == "ContentDirectory" { content = "<SystemUpdateID>\(updateID)</SystemUpdateID>" }
        else if service == "ConnectionManager" { content = "<SourceProtocolInfo>\((role ?? (server ? "server" : "renderer")) == "server" ? SharedMedia.protocolInfo : "")</SourceProtocolInfo></e:property><e:property><SinkProtocolInfo>\((role ?? (server ? "server" : "renderer")) == "renderer" ? "http-get:*:*:*" : "")</SinkProtocolInfo></e:property><e:property><CurrentConnectionIDs>0</CurrentConnectionIDs>" }
        else {
            let vars = service == "AVTransport" ? "<TransportState val=\"\(xmlEscape(state["transportState"] as? String ?? "NO_MEDIA_PRESENT"))\"/><CurrentTrackURI val=\"\(xmlEscape(state["url"] as? String ?? ""))\"/><CurrentPlayMode val=\"\(xmlEscape(state["playMode"] as? String ?? "NORMAL"))\"/>" : "<Volume channel=\"Master\" val=\"\(state["volume"] as? Int ?? 100)\"/><Mute channel=\"Master\" val=\"\((state["muted"] as? Bool ?? false) ? 1 : 0)\"/>"
            let namespace = service == "AVTransport" ? "AVT" : "RCS"
            let details = service == "AVTransport" ? "<AVTransportURI val=\"\(xmlEscape(state["url"] as? String ?? ""))\"/><AVTransportURIMetaData val=\"\(xmlEscape(state["metadata"] as? String ?? ""))\"/><CurrentTrackMetaData val=\"\(xmlEscape(state["metadata"] as? String ?? ""))\"/><CurrentTrackDuration val=\"\(duration(state["duration"]))\"/><RelativeTimePosition val=\"\(duration(state["position"]))\"/>" : ""
            content = "<LastChange>\(xmlEscape("<Event xmlns=\"urn:schemas-upnp-org:metadata-1-0/\(namespace)/\"><InstanceID val=\"0\">\(vars)\(details)</InstanceID></Event>"))</LastChange>"
        }
        return Data("<?xml version=\"1.0\"?><e:propertyset xmlns:e=\"urn:schemas-upnp-org:event-1-0\"><e:property>\(content)</e:property></e:propertyset>".utf8)
    }
    func notify(_ service: String) { events.notify(service: service, body: eventBody(service: service)) }
}
final class PendingCommand { let semaphore = DispatchSemaphore(value: 0); var ok = false }
func duration(_ value: Any?) -> String { let n = min(max(0, (value as? Double) ?? 0), 3_600_000); let seconds = Int(n); return String(format: "%02d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60) }
func parseDuration(_ text: String) -> Double? { let parts = text.split(separator: ":"); guard parts.count == 3, let h = Double(parts[0]), let m = Double(parts[1]), let s = Double(parts[2]), h >= 0, h <= 1000, m >= 0, m < 60, s >= 0, s < 60 else { return nil }; return h * 3600 + m * 60 + s }
