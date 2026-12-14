import SwiftUI

struct VoiceCallPillButton: View {
  let title: String
  let systemImage: String
  let size: CGSize
  let tint: Color
  let fill: AnyShapeStyle
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Image(systemName: systemImage)
        .font(.system(size: size.height * 0.4, weight: .semibold))
        .foregroundStyle(tint)
        .frame(width: size.width, height: size.height)
        .background(fill, in: .capsule)
        .contentShape(.capsule)
    }
    .buttonStyle(.plain)
    .help(title)
    .accessibilityLabel(title)
  }
}
