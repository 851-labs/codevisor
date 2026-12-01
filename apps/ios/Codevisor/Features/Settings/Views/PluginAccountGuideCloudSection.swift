import CodevisorCore
import SwiftUI

struct PluginAccountGuideCloudSection: View {
  let step: ServerPluginAccountGuide.Step
  let isChecking: Bool
  let onCheck: () -> Void

  var body: some View {
    Section {
      LabeledContent("Codevisor Cloud", value: "Not signed in")
      Button("Check Again", action: onCheck).disabled(isChecking)
    } footer: {
      Text("Sign in on the computer this plugin runs on. Setup continues here once it's signed in.")
    }
  }
}
