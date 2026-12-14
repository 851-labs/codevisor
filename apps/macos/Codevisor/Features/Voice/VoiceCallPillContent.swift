import CodevisorCore
import CodevisorUI
import SwiftUI

struct VoiceCallPillContent: View {
  static let margin: CGFloat = 24

  let environment: AppEnvironment
  let onResize: (CGSize) -> Void
  let onMove: () -> Void

  var body: some View {
    VoiceCallPill(calls: environment.voiceCalls) { call, size in
      avatar(of: call, size: size)
    } handle: { call in
      VoiceCallPillHandle(help: "Drag to move. Click to open \(call.botName).", onClick: { open(call) }, onMove: onMove)
    }
    .fixedSize()
    .padding(Self.margin)
    .onGeometryChange(for: CGSize.self) {
      $0.size
    } action: {
      onResize($0)
    }
  }

  @ViewBuilder
  private func avatar(of call: VoiceCall, size: CGFloat) -> some View {
    if let bot = environment.bots.bot(forSession: call.botSessionId, serverId: call.serverId) {
      BotAvatar(bot: bot, size: size)
    } else {
      BotSymbolAvatar(symbolName: "phone.fill", size: size)
    }
  }

  private func open(_ call: VoiceCall) {
    NSApp.activate(ignoringOtherApps: true)
    NotificationCenter.default.post(
      name: .codevisorOpenChatNotification, object: nil,
      userInfo: ["sessionId": call.botSessionId.uuidString, "serverId": call.serverId])
  }
}
