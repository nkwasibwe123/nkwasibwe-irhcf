// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "NCCDeviceSigner",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "NCCDeviceSigner", targets: ["NCCDeviceSigner"])
    ],
    targets: [
        .target(name: "NCCDeviceSigner", path: "Sources"),
        .testTarget(name: "NCCDeviceSignerTests", dependencies: ["NCCDeviceSigner"], path: "Tests")
    ]
)
