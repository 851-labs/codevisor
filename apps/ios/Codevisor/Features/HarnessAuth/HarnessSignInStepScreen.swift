import CodevisorCore
import CodevisorUI
import SwiftUI

struct HarnessSignInStepScreen: View {
  let step: HarnessSignInStep

  var body: some View {
    HarnessLoginStepScreen(
      harnessName: step.title,
      step: .flow(step.flow),
      submitCode: step.submit,
      submitApiKey: { _, _, _ in nil },
      cancel: step.cancel,
      instructions: step.instructions
    )
  }
}
