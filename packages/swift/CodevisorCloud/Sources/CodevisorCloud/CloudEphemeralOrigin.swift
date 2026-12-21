public struct CloudEphemeralOrigin: Codable, Equatable, Sendable {
  public var provider: String
  public var ownerDeviceId: String

  public init(provider: String, ownerDeviceId: String) {
    self.provider = provider
    self.ownerDeviceId = ownerDeviceId
  }

  public var label: String {
    "Sandbox · \(providerName)"
  }

  public var providerName: String {
    switch provider {
    case "e2b": "E2B"
    case "modal": "Modal"
    case "daytona": "Daytona"
    case "vercel": "Vercel Sandbox"
    case "instabox": "InstaBox"
    case "runpod": "Runpod"
    case "tart": "Tart"
    case "tart-orchard": "Tart Orchard"
    case "apple-container": "Apple Containers"
    default: provider
    }
  }
}
