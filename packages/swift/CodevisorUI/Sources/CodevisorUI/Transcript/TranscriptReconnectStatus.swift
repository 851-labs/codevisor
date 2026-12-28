import CodevisorCore
import SwiftUI

extension EnvironmentValues {
  @Entry var transcriptStatus = SessionController.TranscriptSyncStatus.reconnecting
}

public struct TranscriptReconnectStatus<Content: View>: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var revealedChat: ObjectIdentifier?
  private let controller: SessionController
  private let isReady: Bool
  private let content: (Bool) -> Content

  public init(controller: SessionController, isReady: Bool, @ViewBuilder content: @escaping (Bool) -> Content) {
    self.controller = controller
    self.isReady = isReady
    self.content = content
  }

  public var body: some View {
    let status = isReady ? controller.transcriptSyncStatus : nil
    let chat = status == nil ? nil : ObjectIdentifier(controller)
    let isVisible = status == .offline || (chat != nil && chat == revealedChat)
    content(isVisible)
      .environment(\.transcriptStatus, status ?? .reconnecting)
      .animation(Motion.indicator(reduceMotion: reduceMotion), value: isVisible)
      .task(id: chat) {
        revealedChat = nil
        guard let chat else { return }
        try? await Task.sleep(for: .milliseconds(500))
        guard !Task.isCancelled else { return }
        revealedChat = chat
      }
  }
}
