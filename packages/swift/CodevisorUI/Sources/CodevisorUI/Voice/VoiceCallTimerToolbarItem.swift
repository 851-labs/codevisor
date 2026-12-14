import CodevisorCore
import SwiftUI

public struct VoiceCallTimerToolbarItem: ToolbarContent {
  @Environment(AppEnvironment.self) private var environment
  private let shownBot: Bot?
  private let placement: ToolbarItemPlacement
  private let onOpen: () -> Void

  public init(besides shownBot: Bot?, placement: ToolbarItemPlacement, onOpen: @escaping () -> Void) {
    self.shownBot = shownBot
    self.placement = placement
    self.onOpen = onOpen
  }

  public var body: some ToolbarContent {
    if let call = callElsewhere {
      ToolbarItem(placement: placement) {
        Button(action: onOpen) {
          VoiceCallTimerLabel(call: call)
        }
        .buttonStyle(.borderedProminent)
        .tint(.green)
        .accessibilityLabel("On a call with \(call.botName)")
        .accessibilityHint("Opens the call")
        .accessibilityIdentifier("voice.call.timer")
      }
    }
  }

  private var callElsewhere: VoiceCall? {
    guard let call = environment.voiceCalls.call, call.botSessionId != shownBot?.sessionId else { return nil }
    return call
  }
}
