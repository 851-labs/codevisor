import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideStepRow: View {
  let step: ServerPluginAccountGuide.Step
  let position: PluginAccountGuideStepPosition
  let progress: PluginAccountGuideStepProgress
  let canRevisit: Bool
  @Bindable var model: PluginAccountGuideModel
  let onSubmit: () -> Void

  var body: some View {
    if canRevisit {
      Button {
        model.revisit(stepAt: position.index)
      } label: {
        row
      }
      .buttonStyle(.plain)
      .help("Show this step")
      .accessibilityLabel(accessibilityLabel)
      .accessibilityHint("Shows this step")
    } else {
      row.accessibilityElement(children: progress == .current ? .contain : .combine)
    }
  }

  private var row: some View {
    HStack(alignment: .top, spacing: 12) {
      PluginAccountGuideStepMarker(number: position.number, progress: progress)
      VStack(alignment: .leading, spacing: 10) {
        title
        if progress == .current {
          PluginAccountGuideCurrentStep(step: step, model: model, onSubmit: onSubmit)
        }
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 9)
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
  }
}

private struct PluginAccountGuideCurrentStep: View {
  let step: ServerPluginAccountGuide.Step
  @Bindable var model: PluginAccountGuideModel
  let onSubmit: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(step.detail)
        .font(.callout)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
      ForEach(Array(model.fields(in: step).enumerated()), id: \.element.id) { index, field in
        PluginAccountGuideField(
          field: field, value: $model.draft.values[field.key], focusesOnAppear: index == 0, onSubmit: onSubmit)
      }
      if let errorMessage = model.errorMessage {
        Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
          .font(.callout)
          .foregroundStyle(.red)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }
}
