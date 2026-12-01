// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "DLNAHelper",
    platforms: [.macOS(.v12)],
    products: [.executable(name: "dlna-helper", targets: ["DLNAHelper"])],
    targets: [
        .target(name: "DLNACore"),
        .target(name: "DLNAService", dependencies: ["DLNACore"]),
        .executableTarget(name: "DLNAHelper", dependencies: ["DLNACore", "DLNAService"]),
        .testTarget(name: "DLNACoreTests", dependencies: ["DLNACore"]),
        .testTarget(name: "DLNAServiceTests", dependencies: ["DLNAService", "DLNACore"])
    ]
)
