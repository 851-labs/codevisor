import CodevisorCore
import CodevisorUI

enum PluginAccountGuidePage: Hashable {
  case cloud
  case link(stepIndex: Int)
  case form(stepIndices: [Int])

  @MainActor
  static func pages(in model: PluginAccountGuideModel) -> [PluginAccountGuidePage] {
    let cloud: [PluginAccountGuidePage] = model.needsCloudSignIn ? [.cloud] : []
    let steps = model.steps.indices.filter { model.steps[$0].id != model.cloudSignInStep?.id }
    return cloud
      + steps.reduce(into: []) { pages, index in
        let step = model.steps[index]
        if !step.fields.isEmpty, case let .form(indices)? = pages.last {
          pages[pages.count - 1] = .form(stepIndices: indices + [index])
        } else if !step.fields.isEmpty {
          pages.append(.form(stepIndices: [index]))
        } else if step.link != nil {
          pages.append(.link(stepIndex: index))
        }
      }
  }

  var isForm: Bool {
    if case .form = self { return true }
    return false
  }
}
