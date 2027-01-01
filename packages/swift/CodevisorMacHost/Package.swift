// swift-tools-version: 6.2
import Foundation
import PackageDescription

let computerUse = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
  .appendingPathComponent("Sources/CodevisorMacHost/ComputerUse/ComputerUseCall.swift")
let features: [SwiftSetting] =
  FileManager.default.fileExists(atPath: computerUse.path) ? [.define("CODEVISOR_COMPUTER_USE")] : []

let package = Package(
  name: "CodevisorMacHost",
  platforms: [.macOS(.v14)],
  products: [
    .library(name: "CodevisorMacHost", type: .dynamic, targets: ["CodevisorMacHost"])
  ],
  targets: [
    .target(name: "CodevisorMacHost", swiftSettings: features),
    .testTarget(name: "CodevisorMacHostTests", dependencies: ["CodevisorMacHost"]),
  ]
)
