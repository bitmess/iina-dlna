import Foundation

private final class NoRedirect: NSObject, URLSessionDataDelegate {
    let done = DispatchSemaphore(value: 0)
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {}
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) { done.signal() }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}
/// Called under ServiceRouter's lock; deliveries run serially and have strict per-request timeouts.
final class EventSubscriptions {
    struct Subscription { let sid: String; let peer: String; let path: String; let callback: URL; var expiry: Date; var sequence: UInt32 }
    var subscriptions: [String: Subscription] = [:]
    private let schedule: (@escaping () -> Void) -> Void
    private let inFlight: DispatchSemaphore
    init(capacity: Int = 32, schedule: ((@escaping () -> Void) -> Void)? = nil) {
        inFlight = DispatchSemaphore(value: capacity)
        let queue = DispatchQueue(label: "org.iina.dlna.events")
        self.schedule = schedule ?? { work in queue.async(execute: work) }
    }
    private let deliveryLock = NSLock()
    private var live = Set<String>()
    private var sessions: [String: URLSession] = [:]
    static func callback(_ header: String, peer: String) -> URL? {
        guard header.hasPrefix("<"), header.hasSuffix(">"), header.filter({ $0 == "<" }).count == 1, let url = URL(string: String(header.dropFirst().dropLast())), url.scheme == "http", url.host == peer, url.user == nil, url.password == nil, url.fragment == nil, (url.port ?? 80) > 0, (url.port ?? 80) <= 65535 else { return nil }
        // Numeric peer comparison above prevents DNS rebinding and cross-host callbacks.
        return url
    }
    func clear() { subscriptions.removeAll(); deliveryLock.lock(); live.removeAll(); let active = Array(sessions.values); sessions.removeAll(); deliveryLock.unlock(); active.forEach { $0.invalidateAndCancel() } }
    private func revoke(_ sid: String) { deliveryLock.lock(); live.remove(sid); let session = sessions.removeValue(forKey: sid); deliveryLock.unlock(); session?.invalidateAndCancel() }
    func handle(_ request: Request, peer: String, initial: Data, path: String) -> Response {
        for sid in subscriptions.keys.filter({ subscriptions[$0]!.expiry <= Date() }) { subscriptions.removeValue(forKey: sid); revoke(sid) }
        let seconds = min(1800, max(30, Int((request.headers["timeout"] ?? "Second-1800").replacingOccurrences(of: "Second-", with: "")) ?? 1800))
        if request.method == "UNSUBSCRIBE" {
            guard request.headers["callback"] == nil, request.headers["nt"] == nil, let sid = request.headers["sid"], let sub = subscriptions[sid], sub.peer == peer, sub.path == path else { return Response(status: 412) }
            subscriptions.removeValue(forKey: sid); revoke(sid); return Response()
        }
        guard request.method == "SUBSCRIBE" else { return Response(status: 405) }
        if let sid = request.headers["sid"] {
            guard request.headers["callback"] == nil, request.headers["nt"] == nil, var sub = subscriptions[sid], sub.peer == peer, sub.path == path else { return Response(status: 412) }
            sub.expiry = Date().addingTimeInterval(Double(seconds)); subscriptions[sid] = sub
            return Response(headers: ["SID":sid,"TIMEOUT":"Second-\(seconds)"])
        }
        guard subscriptions.count < 64, request.headers["nt"] == "upnp:event", let raw = request.headers["callback"], let url = Self.callback(raw, peer: peer) else { return Response(status: 412) }
        let sid = "uuid:" + UUID().uuidString.lowercased()
        var sub = Subscription(sid: sid, peer: peer, path: path, callback: url, expiry: Date().addingTimeInterval(Double(seconds)), sequence: 0)
        deliveryLock.lock(); live.insert(sid); deliveryLock.unlock()
        guard send(sub, body: initial) else { revoke(sid); return Response(status: 503) }
        sub.sequence = 1; subscriptions[sid] = sub
        return Response(headers: ["SID":sid,"TIMEOUT":"Second-\(seconds)"])
    }
    func notify(service: String, body: Data) {
        for sid in subscriptions.keys.filter({ subscriptions[$0]!.expiry <= Date() }) { subscriptions.removeValue(forKey: sid); revoke(sid) }
        for sid in Array(subscriptions.keys) {
            guard var sub = subscriptions[sid], sub.path.contains("/\(service)/") else { continue }
            if send(sub, body: body) {
                sub.sequence = sub.sequence == UInt32.max ? 1 : sub.sequence + 1; subscriptions[sid] = sub
            }
        }
    }
    private func send(_ sub: Subscription, body: Data) -> Bool {
        guard inFlight.wait(timeout: .now()) == .success else { return false }
        schedule { [self, inFlight] in
            defer { inFlight.signal() }
            deliveryLock.lock(); let allowed = live.contains(sub.sid); deliveryLock.unlock()
            guard allowed, sub.expiry > Date() else { return }
            let config = URLSessionConfiguration.ephemeral
            config.timeoutIntervalForRequest = 2; config.timeoutIntervalForResource = 3; config.connectionProxyDictionary = [:]
            let delegate = NoRedirect()
            let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
            deliveryLock.lock(); guard live.contains(sub.sid) else { deliveryLock.unlock(); session.invalidateAndCancel(); return }; sessions[sub.sid] = session; deliveryLock.unlock()
            defer { deliveryLock.lock(); sessions.removeValue(forKey: sub.sid); deliveryLock.unlock(); session.invalidateAndCancel() }
            var request = URLRequest(url: sub.callback); request.httpMethod = "NOTIFY"; request.httpBody = body
            for (key, value) in ["Content-Type":"text/xml; charset=utf-8","NT":"upnp:event","NTS":"upnp:propchange","SID":sub.sid,"SEQ":String(sub.sequence)] { request.setValue(value, forHTTPHeaderField: key) }
            session.dataTask(with: request).resume()
            _ = delegate.done.wait(timeout: .now() + 3)
        }
        return true
    }
}
