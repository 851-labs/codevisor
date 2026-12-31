import CodevisorCore
import SwiftUI

struct FeedCharacterCount: View {
  private static let warning = 20

  let left: Int

  var body: some View {
    HStack(spacing: 6) {
      if left <= Self.warning {
        Text(left, format: .number)
          .font(.caption.monospacedDigit())
          .foregroundStyle(left < 0 ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
      }
      ZStack {
        Circle().stroke(.fill.tertiary, lineWidth: 2)
        Circle()
          .trim(from: 0, to: progress)
          .stroke(tint, style: StrokeStyle(lineWidth: 2, lineCap: .round))
          .rotationEffect(.degrees(-90))
      }
      .frame(width: 16, height: 16)
    }
    .opacity(left == FeedDraft.textLimit ? 0 : 1)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(left < 0 ? "\(-left) characters over the limit" : "\(left) characters left")
  }

  private var progress: Double {
    min(1, 1 - Double(left) / Double(FeedDraft.textLimit))
  }

  private var tint: Color {
    if left < 0 { return .red }
    return left <= Self.warning ? .orange : .accentColor
  }
}
