import CodevisorUI
import SwiftUI

struct PluginAccountGuideSheetBar: View {
  let model: PluginAccountGuideModel
  let onBack: () -> Void
  let onClose: () -> Void

  var body: some View {
    ZStack {
      PluginAccountGuideStepDots(count: model.steps.count, current: model.stepIndex)
      HStack {
        if !model.isFirstStep {
          button("Back", symbol: "chevron.backward", action: onBack).disabled(model.isSaving)
        }
        Spacer()
        button("Close", symbol: "xmark", action: onClose)
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 16)
    .padding(.bottom, 4)
  }

  private func button(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: 14, weight: .semibold))
        .foregroundStyle(.secondary)
        .frame(width: 30, height: 30)
        .background(Color(.tertiarySystemFill), in: Circle())
        .contentShape(Circle())
    }
    .buttonStyle(.plain)
    .frame(width: 44, height: 44)
    .accessibilityLabel(title)
  }
}

private struct PluginAccountGuideStepDots: View {
  let count: Int
  let current: Int

  var body: some View {
    HStack(spacing: 6) {
      ForEach(0..<count, id: \.self) { index in
        Capsule()
          .fill(index == current ? AnyShapeStyle(.tint) : AnyShapeStyle(.quaternary))
          .frame(width: index == current ? 18 : 7, height: 7)
      }
    }
    .animation(.snappy(duration: 0.25), value: current)
    .accessibilityElement()
    .accessibilityLabel("Step \(current + 1) of \(count)")
  }
}
