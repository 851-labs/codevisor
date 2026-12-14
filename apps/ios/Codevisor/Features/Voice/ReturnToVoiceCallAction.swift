import CodevisorUI
import SwiftUI

extension EnvironmentValues {
  @Entry var returnToVoiceCall: ReturnToVoiceCallAction?
}

struct ReturnToVoiceCallAction: Equatable {
  private let identity: HandlerIdentity
  private let handler: () -> Void

  init(identity: HandlerIdentity, _ handler: @escaping () -> Void) {
    self.identity = identity
    self.handler = handler
  }

  func callAsFunction() {
    handler()
  }

  static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.identity == rhs.identity
  }
}
