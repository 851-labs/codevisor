import ACPKit
import CodevisorCore
import CodevisorUI
import SwiftUI
import TranscriptKit

struct TranscriptQuestionRow: View {
  @ClientPreference(FeatureFlag.iosDistribution.preferenceKey, default: false) private var distributionEnabled
  let interaction: TranscriptInteraction
  let inBotConversation: Bool
  let controller: SessionController

  var body: some View {
    switch interaction.content {
    case let .question(question):
      if distributionEnabled, let spec = question.request.questions.first, spec.presentation == .iosInstall,
        question.answer?.entries[spec.id]?.answers.first == spec.options.first?.label,
        let buildId = UUID(uuidString: spec.id), let sessionId = controller.serverSession?.id
      {
        IOSInstallationCard(
          title: spec.header ?? "iPhone build", sessionId: sessionId, buildId: buildId,
          machineId: controller.project.serverId, inBotConversation: inBotConversation)
      } else if question.answer == nil {
        TranscriptQuestionCard(controller: controller, request: question.request, inBotConversation: inBotConversation)
      } else {
        TranscriptQuestionSummaryView(question: question, inBotConversation: inBotConversation)
      }
    case let .iosBuild(build):
      if let sessionId = controller.serverSession?.id {
        IOSBuildCard(
          build: build, sessionId: sessionId, machineId: controller.project.serverId,
          inBotConversation: inBotConversation)
      }
    case let .pluginSetup(setup):
      if let request = ServerPluginSetupRequest.decoded(from: setup.request) {
        PluginSetupRow(setup: setup, request: request, inBotConversation: inBotConversation, controller: controller)
      }
    }
  }
}
