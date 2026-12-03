import CodevisorCore
import CodevisorUI
import SwiftUI

struct HarnessSignInStepSheet: View {
  let step: HarnessSignInStep

  var body: some View {
    HarnessLoginStepSheet(
      harnessName: step.title,
      step: .flow(step.flow),
      submitCode: step.submit,
      submitApiKey: { _, _, _ in nil },
      cancel: step.cancel,
      instructions: step.instructions
    )
  }
}
