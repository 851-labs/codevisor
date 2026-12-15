import Foundation

public struct ServerSandboxVendor: Decodable, Equatable, Sendable, Identifiable {
  public var id: String
  public var displayName: String
  public var setupInstructions: String?
  public var sandboxNoun: String
  public var platform: String
  public var tested: Bool
  public var providerFields: [ServerSandboxField]
  public var profileFields: [ServerSandboxField]

  private enum CodingKeys: String, CodingKey {
    case id, displayName, setupInstructions, sandboxNoun, platform, tested, profileFields
    case providerFields = "accountFields"
  }

  public init(
    id: String,
    displayName: String,
    setupInstructions: String? = nil,
    sandboxNoun: String,
    platform: String,
    tested: Bool,
    providerFields: [ServerSandboxField],
    profileFields: [ServerSandboxField]
  ) {
    self.id = id
    self.displayName = displayName
    self.setupInstructions = setupInstructions
    self.sandboxNoun = sandboxNoun
    self.platform = platform
    self.tested = tested
    self.providerFields = providerFields
    self.profileFields = profileFields
  }
}
