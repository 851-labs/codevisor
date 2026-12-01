import CodevisorCore
import CodevisorUI

enum PluginAccountGuidePage: Hashable {
  case cloud
  case link(stepIndex: Int)
  case fields

  @MainActor
  static func pages(in model: PluginAccountGuideModel) -> [PluginAccountGuidePage] {
    let cloud: [PluginAccountGuidePage] = model.needsCloudSignIn ? [.cloud] : []
    let links = model.steps.indices
      .filter { isGuideStep($0, in: model) && model.steps[$0].link != nil && model.steps[$0].fields.isEmpty }
      .map { PluginAccountGuidePage.link(stepIndex: $0) }
    let hasFields = model.steps.indices.contains { isGuideStep($0, in: model) && !model.steps[$0].fields.isEmpty }
    return cloud + links + (hasFields ? [.fields] : [])
  }

  @MainActor
  private static func isGuideStep(_ index: Int, in model: PluginAccountGuideModel) -> Bool {
    model.steps[index].id != model.cloudSignInStep?.id
  }
}
