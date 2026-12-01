import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideStepPage: View {
  let step: ServerPluginAccountGuide.Step
  let model: PluginAccountGuideModel
  let note: String?
  let onSubmit: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(step.title)
        .font(.title2.bold())
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityAddTraits(.isHeader)
      PluginAccountGuideCurrentStep(step: step, note: note, model: model, onSubmit: onSubmit)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 24)
    .padding(.top, 12)
    .padding(.bottom, 16)
  }
}
