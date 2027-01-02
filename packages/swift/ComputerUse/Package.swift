// swift-tools-version: 6.2
import PackageDescription

let package = Package(
  name: "ComputerUse",
  platforms: [.macOS(.v15)],
  products: [.library(name: "ComputerUse", targets: ["ComputerUse"])],
  targets: [.target(name: "ComputerUse")]
)
