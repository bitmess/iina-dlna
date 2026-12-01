import Foundation

// Each transfer has its own serial delegate queue; the semaphore publishes its result.
private final class HTTPTransfer: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let completed = DispatchSemaphore(value: 0)
    private var body = Data()
    private var response: HTTPURLResponse?
    private var failure: Error?
    private let allowRedirects: Bool
    private let timeout: TimeInterval?
    init(allowRedirects: Bool = true, timeout: TimeInterval? = nil) { self.allowRedirects = allowRedirects; self.timeout = timeout }
    private let limit = 8 * 1024 * 1024

    func run(_ request: URLRequest) throws -> HTTPTransport.Response {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = min(6, timeout ?? 6)
        config.timeoutIntervalForResource = timeout ?? 8
        config.connectionProxyDictionary = [:]
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        let session = URLSession(configuration: config, delegate: self, delegateQueue: queue)
        defer { session.invalidateAndCancel() }
        let task = session.dataTask(with: request)
        task.resume()
        guard completed.wait(timeout: .now() + (timeout.map { $0 + 0.05 } ?? 9)) == .success else {
            task.cancel()
            throw DLNAError("Server request timed out. Check the address and local network connection.")
        }
        if let failure = failure {
            if let issue = failure as? DLNAError { throw issue }
            throw DLNAError("Network request failed: {detail}", ["detail": failure.localizedDescription])
        }
        guard let response = response, let url = response.url else { throw DLNAError("The server did not return an HTTP response.") }
        return HTTPTransport.Response(data: body, status: response.statusCode, url: url)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse, response.expectedContentLength <= limit else {
            failure = DLNAError("Server response is too large or is not HTTP.")
            completionHandler(.cancel)
            return
        }
        self.response = http
        completionHandler(.allow)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard body.count + data.count <= limit else {
            failure = DLNAError("Server response exceeds the 8 MiB limit.")
            dataTask.cancel()
            return
        }
        body.append(data)
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if failure == nil { failure = error }
        completed.signal()
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        guard allowRedirects else { completionHandler(nil); return }
        guard let url = request.url, (try? httpURL(url.absoluteString)) != nil else {
            failure = DLNAError("The server redirected to an invalid URL.")
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }
}

public enum DLNAClient {
    public static func describe(_ location: URL, timeout: TimeInterval? = nil) throws -> MediaServer {
        let url = try httpURL(location.absoluteString)
        return try description(HTTPTransport.sendDetailed(url: url, method: "GET", headers: [:], body: nil, timeout: timeout))
    }

    static func description(_ response: HTTPTransport.Response) throws -> MediaServer {
        guard (200..<300).contains(response.status) else { throw DLNAError("Failed to read device description: HTTP {status}.", ["status": String(response.status)]) }
        return try ProtocolParser.device(response.data, location: response.url)
    }

    public static func browse(location: URL, objectID: String, start: Int, count: Int) throws -> BrowsePage {
        guard start >= 0, (1...500).contains(count), objectID.utf8.count <= 4096 else {
            throw DLNAError("Invalid folder pagination parameters.")
        }
        let server = try describe(location)
        var request = URLRequest(url: try httpURL(server.controlURL))
        request.httpMethod = "POST"
        request.setValue("text/xml; charset=\"utf-8\"", forHTTPHeaderField: "Content-Type")
        request.setValue("\"\(server.serviceType)#Browse\"", forHTTPHeaderField: "SOAPAction")
        request.httpBody = Data(browseEnvelope(objectID: objectID, start: start, count: count, serviceType: server.serviceType).utf8)
        let response = try HTTPTransfer().run(request)
        let (data, status) = (response.data, response.status)
        if !(200..<300).contains(status) {
            // A UPnP Fault carries more useful information than HTTP 500 alone.
            if let xml = String(data: data, encoding: .utf8), xml.contains("Fault") {
                _ = try ProtocolParser.browse(data, baseURL: try httpURL(server.baseURL), start: start)
            }
            throw DLNAError("Failed to read folder: HTTP {status}.", ["status": String(status)])
        }
        return try ProtocolParser.browse(data, baseURL: try httpURL(server.baseURL), start: start)
    }
}

public enum HTTPTransport {
    public struct Response {
        public let data: Data
        public let status: Int
        /// The effective response URL after any allowed redirects.
        public let url: URL
        public init(data: Data, status: Int, url: URL) {
            self.data = data
            self.status = status
            self.url = url
        }
    }

    public static func send(url: URL, method: String, headers: [String: String], body: Data?, allowRedirects: Bool = true) throws -> (Data, Int) {
        let response = try sendDetailed(url: url, method: method, headers: headers, body: body, allowRedirects: allowRedirects)
        return (response.data, response.status)
    }

    public static func sendDetailed(url: URL, method: String, headers: [String: String], body: Data?, allowRedirects: Bool = true, timeout: TimeInterval? = nil) throws -> Response {
        var request = URLRequest(url: try httpURL(url.absoluteString))
        guard timeout.map({ $0.isFinite && $0 > 0 && $0 <= 30 }) ?? true,
              !method.isEmpty, method.utf8.allSatisfy({ (65...90).contains($0) }),
              headers.allSatisfy({ !$0.key.isEmpty && !$0.key.contains(where: { $0.isWhitespace || $0 == ":" }) && !$0.value.utf8.contains(13) && !$0.value.utf8.contains(10) }),
              (body?.count ?? 0) <= 8 * 1024 * 1024 else { throw DLNAError("Invalid HTTP request.") }
        request.httpMethod = method
        request.allHTTPHeaderFields = headers
        request.httpBody = body
        return try HTTPTransfer(allowRedirects: allowRedirects, timeout: timeout).run(request)
    }
}
