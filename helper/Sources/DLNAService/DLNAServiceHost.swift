import Foundation
import Darwin

public enum DLNAServiceHost {
    /// Blocking session host. Nothing persists after return. Parent identity and admin lease are polled once a second.
    public static func run(config: [String: Any], emit: @escaping ([String: Any]) -> Void) throws {
        guard config["server"] as? Bool == true || config["renderer"] as? Bool == true else { throw ServiceError.invalid }
        let parent = getppid(); guard parent > 1 else { throw ServiceError.unavailable }
        let http = try HTTPServer()
        let router = ServiceRouter(config: config, port: http.port, emit: emit)
        let advertiser = SSDPAdvertiser(router: router)
        advertiser.start()
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "org.iina.dlna.supervision"))
        timer.schedule(deadline: .now() + 1, repeating: 1)
        timer.setEventHandler {
            router.lock.lock()
            let shouldStop = router.shouldStop(parentAlive: getppid() == parent && kill(parent, 0) == 0)
            if shouldStop { router.stop() }
            router.lock.unlock()
            if shouldStop { http.stop() }
        }
        timer.resume()
        emit(["event":"ready","endpoint":"http://127.0.0.1:\(http.port)","token":router.token,"status":router.status()])
        http.run { request, peer, localAddress in router.route(request, peer: peer, localAddress: localAddress) }
        timer.cancel(); router.stop(); advertiser.stop(); http.stop()
        emit(["event":"stopped"])
    }
}
