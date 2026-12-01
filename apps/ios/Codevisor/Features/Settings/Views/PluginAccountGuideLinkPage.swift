import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideLinkPage: View {
  let step: ServerPluginAccountGuide.Step
  let model: PluginAccountGuideModel
  let onOpen: (URL) -> Void

  var body: some View {
    Form {
      if let link = step.link, let url = URL(string: link.url) {
        Section {
          Button(link.title) { onOpen(url) }
            .disabled(model.guide == nil)
        } footer: {
          Text(step.hint ?? step.detail)
        }
      }
    }
  }
}
