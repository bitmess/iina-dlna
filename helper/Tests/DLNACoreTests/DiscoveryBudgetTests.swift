import XCTest
@testable import DLNACore

final class DiscoveryBudgetTests: XCTestCase {
    func testUnresponsiveDevicesShareOneDeadlineInsteadOfOneTimeoutPerBatch() {
        let urls = (0..<32).map { URL(string: "http://device/\($0)")! }
        let start = ProcessInfo.processInfo.systemUptime
        let result = DiscoveryProbe.collect(urls, budget: 0.15, perRequest: 0.06) { url, timeout -> String in
            if url.path == "/0" { return "reachable" }
            Thread.sleep(forTimeInterval: timeout)
            throw DLNAError("Server request timed out. Check the address and local network connection.")
        }
        let elapsed = ProcessInfo.processInfo.systemUptime - start
        XCTAssertEqual(result.values, ["reachable"])
        XCTAssertEqual(result.issues.count, 31)
        XCTAssertLessThan(elapsed, 0.65, "Unresponsive batches must not multiply the discovery deadline")
    }

    func testServerAndRendererProbesRunIndependentlyAndBothFinishWithinTheirBudgets() {
        let urls = (0..<16).map { URL(string: "http://device/\($0)")! }
        let completed = expectation(description: "Both discovery roles return")
        completed.expectedFulfillmentCount = 2
        for _ in 0..<2 {
            DispatchQueue.global().async {
                let result = DiscoveryProbe.collect(urls, budget: 0.12, perRequest: 0.06) { _, timeout -> String in
                    XCTAssertGreaterThan(timeout, 0)
                    XCTAssertLessThanOrEqual(timeout, 0.06)
                    Thread.sleep(forTimeInterval: timeout)
                    throw DLNAError("Server request timed out. Check the address and local network connection.")
                }
                XCTAssertTrue(result.values.isEmpty)
                XCTAssertEqual(result.issues.count, 16)
                completed.fulfill()
            }
        }
        wait(for: [completed], timeout: 0.7)
    }

    func testHTTPRejectsInvalidBudgetsBeforeStartingNetworkAccess() {
        for timeout in [0, -1, Double.nan, Double.infinity] {
            XCTAssertThrowsError(try HTTPTransport.sendDetailed(url: URL(string:"http://device/description.xml")!, method:"GET", headers:[:], body:nil, timeout:timeout))
        }
    }
}
