// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "NCCDeviceSigner",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "NCCDeviceSigner", targets: ["NCCDeviceSigner"])
    ],
    dependencies: [
        // Open-source, audited cryptographic primitives for Linux protocol tests.
        // Apple platforms use the system CryptoKit implementation.
        .package(url: "https://github.com/apple/swift-crypto.git", from: "3.0.0")
    ],
    targets: [
        .target(
            name: "NCCDeviceSigner",
            dependencies: [.product(name: "Crypto", package: "swift-crypto")],
            path: "Sources"
        ),
        .testTarget(
            name: "NCCDeviceSignerTests",
            dependencies: ["NCCDeviceSigner", .product(name: "Crypto", package: "swift-crypto")],
            path: "Tests"
        )
    ]
)
