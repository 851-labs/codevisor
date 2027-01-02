// swift-tools-version: 6.2
import Foundation
import PackageDescription

let computerUse = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
  .appendingPathComponent("Sources/CodevisorMacHost/ComputerUse/ComputerUseCall.swift")
let features: [SwiftSetting] =
  FileManager.default.fileExists(atPath: computerUse.path) ? [.define("CODEVISOR_COMPUTER_USE")] : []

let package = Package(
  name: "CodevisorMacHost",
  platforms: [.macOS(.v15)],
  products: [
    .library(name: "CodevisorMacHost", type: .dynamic, targets: ["CodevisorMacHost"])
  ],
  dependencies: [.package(path: "../ComputerUse"), .package(path: "../ScreenSharing")],
  targets: [
    .target(name: "CodevisorClient"),
    .target(
      name: "CGVirtualDisplayPrivate", publicHeadersPath: "include", linkerSettings: [.linkedFramework("CoreGraphics")]),
    .target(
      name: "CodevisorMacHost",
      dependencies: [
        "CodevisorClient", "CGVirtualDisplayPrivate", .product(name: "ComputerUse", package: "ComputerUse"),
        .product(name: "ScreenSharingHost", package: "ScreenSharing"),
      ],
      swiftSettings: features),
    .testTarget(name: "CodevisorMacHostTests", dependencies: ["CodevisorMacHost", "CodevisorClient"]),
  ]
)
