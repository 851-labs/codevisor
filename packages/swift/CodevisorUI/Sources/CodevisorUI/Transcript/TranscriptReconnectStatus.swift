import CodevisorCore
import SwiftUI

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
    let isReconnecting = isReady && controller.isReconnectingCachedTranscript
    let chat = isReconnecting ? ObjectIdentifier(controller) : nil
    let isVisible = chat != nil && chat == revealedChat
    content(isVisible)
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
