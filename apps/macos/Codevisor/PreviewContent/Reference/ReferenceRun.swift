#if DEBUG
  import ACPKit
  import CodevisorCore
  import Foundation

  struct ReferenceRun: Decodable {
    struct Machine: Decodable {
      let deviceId: String
      let name: String
      let icon: String
      let os: String
      var online: Bool
      let url: URL
    }

    let machines: [Machine]
    let preferences: [String: JSONValue]
    let device: String?
    let appearance: String
    let width: Double
    let height: Double
    let readyFile: String
    let referenceTime: TimeInterval?
    let expectedUpdates: Int?
    let hoverTitles: [String]?
    let appVersion: String
    let latestAppVersion: String?
    let localMachine: Bool?
    let completedOnboarding: Bool
    var isInactive: Bool?
    var keepsDesktopTint: Bool?

    static let current: ReferenceRun? = {
      guard let path = ProcessInfo.processInfo.environment["CODEVISOR_REFERENCE"] else { return nil }
      return try! JSONDecoder().decode(ReferenceRun.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
    }()
  }
#endif
