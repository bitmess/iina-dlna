import Foundation

/// All queued descriptions share a deadline; an unreachable LAN cannot add one timeout per batch.
enum DiscoveryProbe {
    static func collect<Value>(_ urls: [URL], budget: TimeInterval = 4, perRequest: TimeInterval = 2,
                               resolve: @escaping (URL, TimeInterval) throws -> Value) -> (values: [Value], issues: [HelperIssue]) {
        let deadline = ProcessInfo.processInfo.systemUptime + max(0, budget)
        let state = ProbeState<Value>()
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 4
        for url in urls {
            queue.addOperation {
                do {
                    let remaining = min(perRequest, deadline - ProcessInfo.processInfo.systemUptime)
                    guard remaining > 0.01 else {
                        throw DLNAError("Server request timed out. Check the address and local network connection.")
                    }
                    let value = try resolve(url, remaining)
                    state.lock.lock(); state.values.append(value); state.lock.unlock()
                } catch {
                    state.lock.lock(); state.issues.append(HelperIssue(error, host: url.host)); state.lock.unlock()
                }
            }
        }
        queue.waitUntilAllOperationsAreFinished()
        return (state.values, state.issues)
    }
}

private final class ProbeState<Value>: @unchecked Sendable {
    let lock = NSLock()
    var values: [Value] = []
    var issues: [HelperIssue] = []
}
