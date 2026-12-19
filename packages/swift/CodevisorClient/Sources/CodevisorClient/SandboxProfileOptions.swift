import Foundation

public struct SandboxProfileOptions: Decodable, Sendable {
  public let maximums: [String: Double]
  public let choices: [String: [ServerSandboxField.Choice]]?

  public init(maximums: [String: Double] = [:], choices: [String: [ServerSandboxField.Choice]]? = nil) {
    self.maximums = maximums
    self.choices = choices
  }
}
