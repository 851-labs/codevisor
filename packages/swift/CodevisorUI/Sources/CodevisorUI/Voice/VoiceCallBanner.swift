import CodevisorCore
import SwiftUI

public struct VoiceCallBanner: View {
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.callableBot) private var bot

  public init() {}

  public var body: some View {
    if let bot, let message = environment.voiceCalls.failureMessage(with: bot) {
      ComposerNoticeRail(
        message,
        kind: .error,
        systemImage: "phone.down",
        onDismiss: environment.voiceCalls.dismissFailure
      )
    }
  }
}
