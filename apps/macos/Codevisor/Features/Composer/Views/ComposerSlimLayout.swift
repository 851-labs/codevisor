import CodevisorCore
import CodevisorUI
import SwiftUI

enum ComposerSlimLayout {
  static let fieldSpacing: CGFloat = 10
  static let voiceCall = VoiceCallMetrics(
    diameter: ComposerSlimAttachMenu.diameter,
    endWidth: 64,
    symbol: .system(size: 14, weight: .semibold)
  )

  static var fieldLeadingInset: CGFloat {
    ComposerSlimAttachMenu.diameter + fieldSpacing
  }

  static func isActive(_ usesSlimComposer: Bool, for controller: SessionController) -> Bool {
    usesSlimComposer && controller.composerQuestion == nil && !controller.isEditingQueuedPrompt
      && !controller.isGoalEditing
  }
}
