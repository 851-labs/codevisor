import SwiftUI

public struct VoiceChatTitle: View {
  public init() {}

  public var body: some View {
    Text("Voice chat")
      .font(.headline)
      .lineLimit(1)
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      .glassEffect(.regular, in: .capsule)
      .accessibilityAddTraits(.isHeader)
      .accessibilityIdentifier("voice.chat.title")
  }
}
