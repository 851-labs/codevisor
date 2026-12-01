import CodevisorCore
import SwiftUI

struct PluginAccountGuideStepRow: View {
  let step: ServerPluginAccountGuide.Step
  let position: PluginAccountGuideStepPosition
  let progress: PluginAccountGuideStepProgress
  let canRevisit: Bool
  let note: String?
  @Bindable var model: PluginAccountGuideModel
  let onSubmit: () -> Void

  #if os(macOS)
    static let horizontalPadding: CGFloat = 12
    private static let verticalPadding: CGFloat = 9
  #else
    static let horizontalPadding: CGFloat = 16
    private static let verticalPadding: CGFloat = 13
  #endif

  var body: some View {
    if canRevisit {
      Button {
        model.revisit(stepAt: position.index)
      } label: {
        row
      }
      .buttonStyle(.plain)
      #if os(macOS)
        .help("Show this step")
      #endif
      .accessibilityLabel(accessibilityLabel)
      .accessibilityHint("Shows this step")
    } else if progress == .current {
      row.accessibilityElement(children: .contain)
    } else {
      row.accessibilityElement(children: .ignore).accessibilityLabel(accessibilityLabel)
    }
  }

  private var row: some View {
    HStack(alignment: .top, spacing: 12) {
      PluginAccountGuideStepMarker(number: position.number, progress: progress)
      VStack(alignment: .leading, spacing: 10) {
        title
        if progress == .current {
          PluginAccountGuideCurrentStep(step: step, note: note, model: model, onSubmit: onSubmit)
        }
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, Self.horizontalPadding)
    .padding(.vertical, Self.verticalPadding)
    .contentShape(Rectangle())
  }

  private var accessibilityLabel: String {
    let label = "Step \(position.number) of \(position.count), \(step.title)"
    return progress == .done ? "\(label), done" : label
  }

  private var title: some View {
    Text(step.title)
      .font(progress == .current ? .body.weight(.semibold) : .body)
      .foregroundStyle(progress == .upcoming ? .secondary : .primary)
      .frame(minHeight: PluginAccountGuideStepMarker.side)
      .accessibilityLabel(progress == .current ? accessibilityLabel : step.title)
      .accessibilityAddTraits(progress == .current ? .isHeader : [])
  }
}
