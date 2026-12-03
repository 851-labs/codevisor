import CodevisorCore
import SwiftUI

struct BotIdentityAvatar: View {
  let editor: BotEditorModel
  let size: CGFloat
  let edit: () -> Void

  var body: some View {
    Button(action: edit) {
      VStack(spacing: 8) {
        avatar
        Text("Edit")
          .font(.subheadline)
          .foregroundStyle(.tint)
      }
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Edit Mascot")
  }

  private var avatar: some View {
    BotAvatar(mascot: editor.mascot, symbolName: editor.symbolName, size: size)
  }
}
