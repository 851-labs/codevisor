import SwiftUI

struct PluginAccountGuideStepMarker: View {
  let number: Int
  let progress: PluginAccountGuideStepProgress

  #if os(macOS)
    static let side: CGFloat = 22
    private static let numeralSize: CGFloat = 12
  #else
    static let side: CGFloat = 26
    private static let numeralSize: CGFloat = 14
  #endif

  var body: some View {
    ZStack {
      switch progress {
      case .done:
        Image(systemName: "checkmark.circle.fill")
          .resizable()
          .foregroundStyle(.white, .green)
      case .current:
        Circle().fill(.tint)
        numeral.foregroundStyle(.white)
      case .upcoming:
        Circle().strokeBorder(.tertiary, lineWidth: 1.5)
        numeral.foregroundStyle(.secondary)
      }
    }
    .frame(width: Self.side, height: Self.side)
    .accessibilityHidden(true)
  }

  private var numeral: some View {
    Text("\(number)").font(.system(size: Self.numeralSize, weight: .semibold, design: .rounded)).monospacedDigit()
  }
}
