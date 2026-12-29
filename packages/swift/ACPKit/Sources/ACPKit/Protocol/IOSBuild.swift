import Foundation

public struct IOSBuild: Sendable, Codable, Equatable {
  public let buildId: String
  public let title: String
  public let version: String
  public let marketingVersion: String?
  public let iconPNGBase64: String?
  public let expiresAt: Double

  public var interactionId: String { "ios_build:" + buildId }

  public var versionLabel: String {
    guard let marketingVersion, !marketingVersion.isEmpty else { return "Build \(version)" }
    return "\(marketingVersion) (\(version))"
  }
}
