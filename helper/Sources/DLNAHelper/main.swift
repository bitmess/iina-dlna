import Foundation
import DLNACore
import DLNAService

let outputLock = NSLock()

func emitObject(_ object: [String: Any]) {
    guard JSONSerialization.isValidJSONObject(object), let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes]) else { return }
    outputLock.lock(); defer { outputLock.unlock() }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([10]))
}

func emit<T: Encodable>(_ value: T) throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    let data = try encoder.encode(value)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([10]))
}

do {
    let args = Array(CommandLine.arguments.dropFirst())
    switch args.first {
    case "serve":
        guard args.count == 2, args[1].utf8.count <= 8192,
              let data = args[1].data(using: .utf8),
              let config = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              config["server"] is Bool, config["renderer"] is Bool,
              let name = config["name"] as? String, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              name.count <= 128, name.rangeOfCharacter(from: .controlCharacters) == nil else {
            throw DLNAError("Invalid DLNA service configuration.")
        }
        do { try DLNAServiceHost.run(config: config, emit: emitObject) }
        catch { throw DLNAError("Unable to start the DLNA service.") }
    case "renderers":
        guard args.count <= 2, let seconds = Double(args.count == 2 ? args[1] : "2") else { throw DLNAError("Invalid SSDP search targets.") }
        emitObject(["renderers": try RendererClient.discover(seconds: seconds).map { item -> Any in
            let data = try JSONEncoder().encode(item)
            return try JSONSerialization.jsonObject(with: data)
        }, "warnings": []])
    case "renderer-describe":
        guard args.count == 2 else { throw DLNAError("Invalid server address.") }
        try emit(RendererClient.describe(serverLocation(args[1])))
    case "renderer":
        guard args.count == 4, args[3].utf8.count <= 131072,
              let data = args[3].data(using: .utf8),
              let arguments = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw DLNAError("Invalid renderer command arguments.")
        }
        try emit(RendererClient.perform(location: httpURL(args[1]), action: args[2], arguments: arguments))
    case "discover":
        guard args.count <= 2, let seconds = Double(args.count == 2 ? args[1] : "2") else {
            throw DLNAError("Usage: dlna-helper discover [0.1–10 seconds]")
        }
        try emit(SSDPDiscovery.discover(seconds: seconds))
    case "describe":
        guard args.count == 2 else { throw DLNAError("Usage: dlna-helper describe <server address>") }
        try emit(DLNAClient.describe(serverLocation(args[1])))
    case "browse":
        guard args.count == 5, let start = Int(args[3]), let count = Int(args[4]) else {
            throw DLNAError("Usage: dlna-helper browse <server address> <folder ID> <start> <count>")
        }
        try emit(DLNAClient.browse(location: serverLocation(args[1]), objectID: args[2], start: start, count: count))
    default:
        throw DLNAError("Usage: dlna-helper discover|describe|browse; see README.md.")
    }
} catch {
    try? emit(HelperIssue(error))
    exit(1)
}
