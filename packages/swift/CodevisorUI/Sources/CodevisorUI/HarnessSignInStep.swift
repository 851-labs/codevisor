import CodevisorCore
import SwiftUI

public struct HarnessSignInStep: Identifiable {
  public enum Kind: String, Sendable {
    case pasteCode, deviceCode, browser
  }

  public let id: String
  public let title: String
  public let kind: Kind
  public let url: String?
  public let userCode: String?
  public let instructions: String?
  public let submit: (String) async -> String?
  public let cancel: () -> Void

  public var flow: ServerHarnessAuthFlow {
    var flow = ServerHarnessAuthFlow(id: id, accountId: id, kind: kind.rawValue, url: url)
    flow.userCode = userCode
    return flow
  }
}

public struct HarnessSignInStepView {
  let make: (HarnessSignInStep) -> AnyView

  public init<Content: View>(@ViewBuilder _ make: @escaping (HarnessSignInStep) -> Content) {
    self.make = { AnyView(make($0)) }
  }
}

extension EnvironmentValues {
  @Entry public var harnessSignInStepView: HarnessSignInStepView?
}
