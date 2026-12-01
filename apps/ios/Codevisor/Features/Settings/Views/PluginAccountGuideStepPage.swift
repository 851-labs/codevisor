import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideStepPage: View {
  let step: ServerPluginAccountGuide.Step
  let model: PluginAccountGuideModel
  let note: String?
  let onSubmit: () -> Void

  var body: some View {
    PluginAccountGuideCurrentStep(step: step, note: note, model: model, onSubmit: onSubmit)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 24)
      .padding(.top, 8)
      .padding(.bottom, 16)
  }
}
