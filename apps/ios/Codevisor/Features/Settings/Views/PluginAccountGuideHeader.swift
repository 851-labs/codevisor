import CodevisorUI
import SwiftUI

struct PluginAccountGuideHeader: View {
  let model: PluginAccountGuideModel

  var body: some View {
    PluginSheetHeader(title: model.title, subtitle: progress, pairsWithCodevisor: false) {
      PluginAccountGuideIcon(model: model, side: PluginSheetLayout.iconSide)
    }
    .padding(.top, 4)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }

  private var progress: String? {
    guard model.steps.count > 1 else { return nil }
    return "Step \(model.stepIndex + 1) of \(model.steps.count)"
  }
}
