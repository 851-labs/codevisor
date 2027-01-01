// swift-tools-version: 6.2
import PackageDescription

let package = Package(
  name: "ScreenSharing",
  platforms: [.macOS(.v15)],
  products: [
    .library(name: "ScreenSharingHost", targets: ["ScreenSharing", "ScreenSharingV2"])
  ],
  targets: [
    .systemLibrary(name: "CZlib", path: "CZlib"),
    .target(
      name: "ScreenSharing", dependencies: ["CZlib"],
      exclude: [
        "Render", "VNC/VNCScreenSharingSession.swift", "Viewer", "Audio/ScreenSharingAudioPlayer.swift",
        "Audio/ScreenSharingViewerAudio.swift",
      ]),
    .target(
      name: "ScreenSharingV2", dependencies: ["ScreenSharing"],
      exclude: [
        "Present", "Session/ScreenSharingV2ViewingSession.swift", "Session/ScreenSharingMediaEndpoint.swift",
        "Session/ScreenSharingV2Connector.swift",
        "Session/ScreenSharingV2IrohConnection.swift", "Transport/ScreenSharingMediaBytes.swift",
        "Transport/ScreenSharingIrohMediaTransport.swift",
      ]),
  ]
)
