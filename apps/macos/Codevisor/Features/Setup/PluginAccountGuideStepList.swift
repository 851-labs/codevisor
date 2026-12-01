import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideStepList: View {
  @Bindable var model: PluginAccountGuideModel
  let onSubmit: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      ForEach(Array(model.steps.enumerated()), id: \.element.id) { index, step in
        if index > 0 { Divider().padding(.leading, 46) }
        PluginAccountGuideStepRow(
          step: step,
          position: PluginAccountGuideStepPosition(index: index, count: model.steps.count),
          progress: progress(of: index),
          canRevisit: model.canRevisit(stepAt: index),
          model: model,
          onSubmit: onSubmit
        )
      }
    }
    .background(.quinary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(.separator.opacity(0.6))
    }
  }

  private func progress(of index: Int) -> PluginAccountGuideStepProgress {
    if model.isFinished(stepAt: index) { return .done }
    if index == model.stepIndex { return .current }
    return .upcoming
  }
}
