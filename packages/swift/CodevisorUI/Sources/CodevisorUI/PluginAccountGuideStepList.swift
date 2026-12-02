import CodevisorCore
import SwiftUI

public struct PluginAccountGuideStepList: View {
  @Bindable var model: PluginAccountGuideModel
  let cloudSignInNote: String?
  let onSubmit: () -> Void

  public init(model: PluginAccountGuideModel, cloudSignInNote: String? = nil, onSubmit: @escaping () -> Void) {
    self.model = model
    self.cloudSignInNote = cloudSignInNote
    self.onSubmit = onSubmit
  }

  public var body: some View {
    VStack(spacing: 0) {
      ForEach(Array(model.steps.enumerated()), id: \.element.id) { index, step in
        if index > 0 { Divider().padding(.leading, dividerInset) }
        PluginAccountGuideStepRow(
          step: step,
          position: PluginAccountGuideStepPosition(index: index, count: model.steps.count),
          progress: progress(of: index),
          canRevisit: model.canRevisit(stepAt: index),
          note: note(for: index),
          model: model,
          onSubmit: onSubmit
        )
        .id(index)
      }
    }
    .background(PluginAccountGuideStepListBackground())
  }

  private var dividerInset: CGFloat {
    PluginAccountGuideStepMarker.side + PluginAccountGuideMetrics.rowHorizontalPadding + 12
  }

  private func note(for index: Int) -> String? {
    model.isOnCloudSignInStep && index == model.stepIndex ? cloudSignInNote : nil
  }

  private func progress(of index: Int) -> PluginAccountGuideStepProgress {
    if model.isFinished(stepAt: index) { return .done }
    if index == model.stepIndex { return .current }
    return .upcoming
  }
}

private struct PluginAccountGuideStepListBackground: View {
  #if os(macOS)
    private let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)

    var body: some View {
      shape.fill(.quinary).overlay { shape.strokeBorder(.separator.opacity(0.6)) }
    }
  #else
    var body: some View {
      RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color(.secondarySystemGroupedBackground))
    }
  #endif
}
