// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "AcousticLab", platforms: [.macOS(.v14), .tvOS(.v17), .iOS(.v17)], products: [
    .library(name: "AcousticCore", targets: ["AcousticCore"]),
    .library(name: "AcousticTransport", targets: ["AcousticTransport"]),
    .library(name: "DisplayCore", targets: ["DisplayCore"]),
    .library(name: "DenonControl", targets: ["DenonControl"]),
    .executable(name: "acoustic-lab", targets: ["AcousticMac"])
], dependencies: [.package(path: "Vendor/HAP"), .package(url: "https://github.com/apple/swift-nio.git", exact: "2.102.0")], targets: [
    .target(name: "DenonControl", resources: [.process("Resources")]),
    .target(name: "AcousticCore"),
    .target(name: "AcousticTransport"),
    // Sensor loops run per photo on device; Debug builds would otherwise take seconds per frame.
    .target(name: "DisplayCore", swiftSettings: [.unsafeFlags(["-O"], .when(configuration: .debug))]),
    .executableTarget(name: "AcousticMac", dependencies: ["AcousticCore", "AcousticTransport", "DenonControl", .product(name: "NIO", package: "swift-nio"), .product(name: "NIOHTTP1", package: "swift-nio"), .product(name: "HAP", package: "HAP", condition: .when(platforms: [.macOS]))]),
    .testTarget(name: "AcousticCoreTests", dependencies: ["AcousticCore"]),
    .testTarget(name: "DisplayCoreTests", dependencies: ["DisplayCore"]),
    .testTarget(name: "AcousticTransportTests", dependencies: ["AcousticTransport"]),
    .testTarget(name: "DenonControlTests", dependencies: ["DenonControl"], resources: [.copy("Fixtures")]),
    // Holds a link to the file of the iPhone app that operates the receiver.
    .testTarget(name: "ReceiverHubTests", dependencies: ["DenonControl", "AcousticTransport"])
], swiftLanguageModes: [.v5])
